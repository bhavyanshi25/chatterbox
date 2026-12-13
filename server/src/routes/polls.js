import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Poll } from '../models/Poll.js';
import { parse } from '../middleware/validate.js';
import { getMemberConversation } from '../services/conversations.js';
import { badRequest, notFound } from '../utils/errors.js';

const createSchema = z.object({
  question: z.string().trim().min(1).max(240),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(8),
}).strict();
const voteSchema = z.object({ optionIndex: z.number().int().min(0).max(7) }).strict();
const idOf = (value) => String(value?._id ?? value);

function serializePoll(poll, viewerId) {
  return {
    id: idOf(poll),
    conversationId: idOf(poll.conversation),
    creatorId: idOf(poll.creator),
    question: poll.question,
    options: poll.options.map((option, index) => ({
      index,
      text: option.text,
      votes: poll.votes.filter((vote) => vote.optionIndex === index).length,
    })),
    totalVotes: poll.votes.length,
    myVote: viewerId == null
      ? undefined
      : poll.votes.find((vote) => idOf(vote.user) === String(viewerId))?.optionIndex ?? null,
    createdAt: poll.createdAt,
  };
}

export function pollsRouter(realtime) {
  const router = Router();

  router.get('/conversations/:conversationId', async (req, res) => {
    const conversation = await getMemberConversation(req.params.conversationId, req.user._id);
    if (conversation.type !== 'group') throw badRequest('Polls are only available in group chats.');
    const polls = await Poll.find({ conversation: conversation._id }).sort({ createdAt: 1 });
    res.json({ polls: polls.map((poll) => serializePoll(poll, req.user._id)) });
  });

  router.post('/conversations/:conversationId', async (req, res) => {
    const conversation = await getMemberConversation(req.params.conversationId, req.user._id);
    if (conversation.type !== 'group') throw badRequest('Polls are only available in group chats.');
    const input = parse(createSchema, req.body);
    const options = input.options.map((text) => text.trim());
    if (new Set(options.map((text) => text.toLocaleLowerCase())).size !== options.length) {
      throw badRequest('Poll options must be unique.');
    }
    const poll = await Poll.create({
      conversation: conversation._id,
      creator: req.user._id,
      question: input.question,
      options: options.map((text) => ({ text })),
      votes: [],
    });
    const payload = serializePoll(poll, req.user._id);
    realtime.toConversation(idOf(conversation), 'poll:created', serializePoll(poll));
    res.status(201).json({ poll: payload });
  });

  router.post('/:pollId/vote', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.pollId)) throw notFound('Poll not found.');
    const { optionIndex } = parse(voteSchema, req.body);
    const poll = await Poll.findById(req.params.pollId);
    if (!poll) throw notFound('Poll not found.');
    const conversation = await getMemberConversation(poll.conversation, req.user._id);
    if (conversation.type !== 'group') throw notFound('Poll not found.');
    if (optionIndex >= poll.options.length) throw badRequest('Choose a valid poll option.');

    const updated = await Poll.findOneAndUpdate(
      { _id: poll._id, 'votes.user': { $ne: req.user._id } },
      { $push: { votes: { user: req.user._id, optionIndex } } },
      { returnDocument: 'after' }
    );
    if (!updated) throw badRequest('You have already voted in this poll.');
    const payload = serializePoll(updated, req.user._id);
    realtime.toConversation(idOf(conversation), 'poll:updated', serializePoll(updated));
    res.json({ poll: payload });
  });

  return router;
}
