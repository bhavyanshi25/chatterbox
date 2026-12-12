import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Poll } from '../src/models/Poll.js';
import { Status } from '../src/models/Status.js';
import {
  connectSocket,
  createUser,
  collectEvents,
  emitWithAck,
  startServer,
  waitForEvent,
} from './helpers.js';

let server;
let alice;
let bob;
let outsider;
let direct;
let group;

before(async () => {
  server = await startServer();
  [alice, bob, outsider] = await Promise.all(['Story Alice', 'Story Bob', 'Story Outsider'].map((name) => createUser(server, name)));
  direct = (await alice.agent.post('/api/conversations/direct').send({ userId: bob.user.id })).body.conversation;
  group = (await alice.agent.post('/api/conversations/group').send({
    name: 'Poll group',
    memberIds: [bob.user.id],
  })).body.conversation;
});

after(async () => {
  await server.stop();
});

describe('status stories', () => {
  test('new statuses are broadcast to contacts but not unrelated users', async () => {
    const aliceSocket = await connectSocket(server, alice.cookie);
    const bobSocket = await connectSocket(server, bob.cookie);
    const outsiderSocket = await connectSocket(server, outsider.cookie);
    const incoming = waitForEvent(bobSocket, 'status:new');
    const unrelated = collectEvents(outsiderSocket, 'status:new', 300);
    const created = await alice.agent.post('/api/statuses').field('text', 'Live story');
    assert.equal(created.status, 201);
    assert.equal((await incoming).id, created.body.status.id);
    assert.equal((await unrelated).length, 0);
    const reaction = waitForEvent(aliceSocket, 'status:reaction');
    await bob.agent.post(`/api/statuses/${created.body.status.id}/reactions`).send({ emoji: '❤️' });
    assert.deepEqual(await reaction, {
      statusId: created.body.status.id,
      reaction: { userId: bob.user.id, emoji: '❤️' },
    });
    aliceSocket.disconnect();
    bobSocket.disconnect();
    outsiderSocket.disconnect();
  });

  test('status is visible to chat contacts, records one view, and expires', async () => {
    const created = await alice.agent.post('/api/statuses').field('text', 'A little update');
    assert.equal(created.status, 201);
    const status = created.body.status;
    assert.ok(new Date(status.expiresAt).getTime() - Date.now() > 23 * 60 * 60 * 1000);

    const visible = await bob.agent.get('/api/statuses');
    assert.ok(visible.body.statuses.some((item) => item.id === status.id));
    const hidden = await outsider.agent.get('/api/statuses');
    assert.ok(!hidden.body.statuses.some((item) => item.id === status.id));

    await bob.agent.post(`/api/statuses/${status.id}/view`).send({});
    await bob.agent.post(`/api/statuses/${status.id}/view`).send({});
    const viewers = await alice.agent.get(`/api/statuses/${status.id}/viewers`);
    assert.equal(viewers.body.status.viewers.length, 1);
    assert.equal(viewers.body.status.viewers[0].id, bob.user.id);

    await Status.updateOne({ _id: status.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expiredImage = await bob.agent.get(`/api/statuses/${status.id}/image`);
    assert.equal(expiredImage.status, 404);
  });

  test('photo stories validate image bytes and allow a single reaction per viewer', async () => {
    const created = await alice.agent.post('/api/statuses')
      .field('text', 'Photo')
      .attach('image', Buffer.from('not an image'), { filename: 'story.png', contentType: 'image/png' });
    assert.equal(created.status, 415);

    const { PNG_1x1 } = await import('./helpers.js');
    const photo = await alice.agent.post('/api/statuses')
      .attach('image', PNG_1x1, { filename: 'story.png', contentType: 'image/png' });
    assert.equal(photo.status, 201);
    const image = await bob.agent.get(photo.body.status.imageUrl);
    assert.equal(image.status, 200);
    assert.match(image.headers['content-type'], /image\/png/);

    await bob.agent.post(`/api/statuses/${photo.body.status.id}/reactions`).send({ emoji: '❤️' });
    await bob.agent.post(`/api/statuses/${photo.body.status.id}/reactions`).send({ emoji: '🎉' });
    const stored = await Status.findById(photo.body.status.id).lean();
    assert.equal(stored.reactions.length, 1);
    assert.equal(stored.reactions[0].emoji, '🎉');
  });

  test('outsiders cannot read an image or react to a contact status', async () => {
    const { PNG_1x1 } = await import('./helpers.js');
    const photo = await alice.agent.post('/api/statuses')
      .attach('image', PNG_1x1, { filename: 'story.png', contentType: 'image/png' });
    assert.equal((await outsider.agent.get(photo.body.status.imageUrl)).status, 404);
    assert.equal(
      (await outsider.agent.post(`/api/statuses/${photo.body.status.id}/reactions`).send({ emoji: '👍' })).status,
      404
    );
  });
});

describe('group polls', () => {
  test('members can create and vote once; results broadcast in real time', async () => {
    const aliceSocket = await connectSocket(server, alice.cookie);
    const bobSocket = await connectSocket(server, bob.cookie);
    const liveUpdate = waitForEvent(bobSocket, 'poll:updated');
    const created = await alice.agent.post(`/api/polls/conversations/${group.id}`)
      .send({ question: 'Choose a colour', options: ['Pink', 'Blue', 'Lilac'] });
    assert.equal(created.status, 201);

    const vote = await bob.agent.post(`/api/polls/${created.body.poll.id}/vote`).send({ optionIndex: 2 });
    assert.equal(vote.status, 200);
    assert.equal(vote.body.poll.options[2].votes, 1);
    assert.equal(vote.body.poll.myVote, 2);
    const broadcast = await liveUpdate;
    assert.equal(broadcast.options[2].votes, 1);
    assert.equal(broadcast.myVote, undefined, 'a voter-specific selection must not be broadcast');
    const alicePoll = await alice.agent.get(`/api/polls/conversations/${group.id}`);
    assert.equal(alicePoll.body.polls[0].myVote, null);
    const duplicate = await bob.agent.post(`/api/polls/${created.body.poll.id}/vote`).send({ optionIndex: 0 });
    assert.equal(duplicate.status, 400);
    assert.equal(await Poll.countDocuments({ conversation: group.id }), 1);
    aliceSocket.disconnect();
    bobSocket.disconnect();
  });

  test('poll routes reject outsiders, direct chats, duplicate choices and invalid votes', async () => {
    assert.equal(
      (await outsider.agent.post(`/api/polls/conversations/${group.id}`).send({ question: 'Q?', options: ['A', 'B'] })).status,
      404
    );
    assert.equal(
      (await alice.agent.post(`/api/polls/conversations/${direct.id}`).send({ question: 'Q?', options: ['A', 'B'] })).status,
      400
    );
    assert.equal(
      (await alice.agent.post(`/api/polls/conversations/${group.id}`).send({ question: 'Q?', options: ['Same', 'same'] })).status,
      400
    );
    const created = await alice.agent.post(`/api/polls/conversations/${group.id}`)
      .send({ question: 'Q?', options: ['A', 'B'] });
    assert.equal((await bob.agent.post(`/api/polls/${created.body.poll.id}/vote`).send({ optionIndex: 2 })).status, 400);
  });
});

describe('audio/video call signaling', () => {
  test('only direct-chat participants can invite and relay accepted call signals', async () => {
    const aliceSocket = await connectSocket(server, alice.cookie);
    const bobSocket = await connectSocket(server, bob.cookie);
    const outsiderSocket = await connectSocket(server, outsider.cookie);
    const incoming = waitForEvent(bobSocket, 'call:incoming');
    const invite = await emitWithAck(aliceSocket, 'call:invite', {
      callId: 'demo-call-1',
      conversationId: direct.id,
      mode: 'video',
    });
    assert.equal(invite.ok, true);
    assert.equal((await incoming).caller.id, alice.user.id);

    const accepted = waitForEvent(aliceSocket, 'call:accepted');
    assert.equal((await emitWithAck(bobSocket, 'call:accept', { callId: 'demo-call-1' })).ok, true);
    await accepted;
    const relayed = waitForEvent(bobSocket, 'call:signal');
    const signal = await emitWithAck(aliceSocket, 'call:signal', {
      callId: 'demo-call-1',
      signal: { type: 'offer', sdp: 'v=0\r\n' },
    });
    assert.equal(signal.ok, true);
    assert.equal((await relayed).signal.type, 'offer');

    const ended = waitForEvent(aliceSocket, 'call:ended');
    await emitWithAck(bobSocket, 'call:reject', { callId: 'demo-call-1' });
    assert.equal((await ended).reason, 'rejected');
    const denied = await emitWithAck(outsiderSocket, 'call:invite', {
      callId: 'demo-call-2',
      conversationId: direct.id,
      mode: 'audio',
    });
    assert.equal(denied.ok, false);
    [aliceSocket, bobSocket, outsiderSocket].forEach((socket) => socket.disconnect());
  });
});
