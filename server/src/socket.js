import mongoose from 'mongoose';
import { Server } from 'socket.io';
import { Conversation } from './models/Conversation.js';
import { User } from './models/User.js';
import { AUTH_COOKIE, readCookie, verifyToken } from './auth/tokens.js';
import { convRoom, userRoom } from './realtime.js';
import { getMemberConversation } from './services/conversations.js';
import { markDelivered, markRead, sendMessage } from './services/messages.js';
import { serializeMessage } from './services/serialize.js';
import { sendSchema } from './routes/conversations.js';
import { parse } from './middleware/validate.js';
import { isDemoAccount } from './utils/demoAccounts.js';
import { z } from 'zod';

const idOf = (value) => String(value?._id ?? value);
const callInviteSchema = z.object({
  callId: z.string().trim().min(1).max(64),
  conversationId: z.string().trim().min(1).max(64),
  mode: z.enum(['audio', 'video']),
}).strict();
const callIdSchema = z.object({ callId: z.string().trim().min(1).max(64) }).strict();
const callSignalSchema = z.object({
  callId: z.string().trim().min(1).max(64),
  signal: z.union([
    z.object({ type: z.enum(['offer', 'answer']), sdp: z.string().max(48000) }).strict(),
    z.object({
      candidate: z.string().max(5000),
      sdpMid: z.string().max(256).nullable(),
      sdpMLineIndex: z.number().int().nullable(),
      usernameFragment: z.string().max(256).nullable().optional(),
    }).strict(),
  ]),
}).strict();

// Wraps a handler so it always answers its ack with { ok, ... } and never
// crashes the socket on bad input.
function withAck(handler) {
  return async (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      reply({ ok: true, ...(await handler(payload ?? {})) });
    } catch (err) {
      const status = err?.status || 500;
      if (status >= 500) console.error('[socket]', err);
      reply({ ok: false, status, error: status >= 500 ? 'Something went wrong.' : err.message });
    }
  };
}

export function createSocketServer(httpServer, config, realtime) {
  const io = new Server(httpServer, {
    cors: { origin: config.clientOrigins, credentials: true },
    maxHttpBufferSize: 64 * 1024, // images go over HTTP; socket payloads are small
  });
  realtime.attach(io);
  const activeCalls = new Map();
  const callsByUser = new Map();

  const endCall = (callId, reason, notify = true) => {
    const call = activeCalls.get(callId);
    if (!call) return;
    clearTimeout(call.timer);
    activeCalls.delete(callId);
    callsByUser.delete(call.callerId);
    callsByUser.delete(call.calleeId);
    if (notify) {
      realtime.toUser(call.callerId, 'call:ended', { callId, reason });
      realtime.toUser(call.calleeId, 'call:ended', { callId, reason });
    }
  };

  const endCallsForUser = (userId) => {
    for (const [callId, call] of activeCalls) {
      if (call.callerId === userId || call.calleeId === userId) endCall(callId, 'disconnected');
    }
  };

  // Authenticate the handshake with the same httpOnly cookie as the REST API.
  io.use(async (socket, next) => {
    try {
      const token = readCookie(socket.handshake.headers.cookie, AUTH_COOKIE);
      const userId = verifyToken(token, config);
      if (!userId || !mongoose.isValidObjectId(userId)) return next(new Error('unauthorized'));
      const user = await User.findById(userId);
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = user;
      next();
    } catch (err) {
      next(err);
    }
  });

  io.on('connection', async (socket) => {
    const user = socket.data.user;
    const me = idOf(user);

    // Register handlers synchronously so no early event is dropped while the
    // async setup below runs.
    socket.on(
      'message:send',
      withAck(async (payload) => {
        const input = parse(sendSchema, payload);
        const conversation = await getMemberConversation(payload.conversationId, user._id);
        const { message, duplicate } = await sendMessage(realtime, { conversation, sender: user, ...input });
        return { message: serializeMessage(message, user._id), duplicate };
      })
    );

    socket.on('typing', async (payload) => {
      const conversationId = String(payload?.conversationId || '');
      if (!socket.rooms.has(convRoom(conversationId))) return;
      socket.to(convRoom(conversationId)).emit('typing', {
        conversationId,
        userId: me,
        isTyping: Boolean(payload?.isTyping),
      });
    });

    socket.on('call:invite', withAck(async (payload) => {
      const input = parse(callInviteSchema, payload);
      if (activeCalls.has(input.callId)) throw Object.assign(new Error('Call id is already in use.'), { status: 409 });
      const conversation = await getMemberConversation(input.conversationId, user._id);
      if (conversation.type !== 'direct') throw Object.assign(new Error('Calls are only available in one-to-one chats.'), { status: 400 });
      const peer = conversation.members.find((member) => idOf(member.user) !== me)?.user;
      const peerId = idOf(peer);
      if (!peer || !realtime.isOnline(peerId)) throw Object.assign(new Error('This person is offline.'), { status: 409 });
      if (callsByUser.has(me) || callsByUser.has(peerId)) throw Object.assign(new Error('One of you is already in a call.'), { status: 409 });
      const call = { callId: input.callId, conversationId: input.conversationId, callerId: me, calleeId: peerId, mode: input.mode, accepted: false };
      call.timer = setTimeout(() => endCall(input.callId, 'missed'), 60 * 1000);
      call.timer.unref?.();
      activeCalls.set(input.callId, call);
      callsByUser.set(me, input.callId);
      callsByUser.set(peerId, input.callId);
      realtime.toUser(peerId, 'call:incoming', {
        callId: input.callId,
        conversationId: input.conversationId,
        mode: input.mode,
        caller: { id: me, name: user.name, avatar: user.avatar },
      });
      return {};
    }));

    socket.on('call:accept', withAck(async (payload) => {
      const { callId } = parse(callIdSchema, payload);
      const call = activeCalls.get(callId);
      if (!call || call.calleeId !== me || call.accepted) {
        throw Object.assign(new Error('This call is no longer available.'), { status: 404 });
      }
      clearTimeout(call.timer);
      call.accepted = true;
      realtime.toUser(call.callerId, 'call:accepted', { callId });
      return {};
    }));

    socket.on('call:reject', withAck(async (payload) => {
      const { callId } = parse(callIdSchema, payload);
      const call = activeCalls.get(callId);
      if (!call || (call.callerId !== me && call.calleeId !== me)) {
        throw Object.assign(new Error('This call is no longer available.'), { status: 404 });
      }
      endCall(callId, call.calleeId === me ? 'rejected' : 'cancelled');
      return {};
    }));

    socket.on('call:signal', withAck(async (payload) => {
      const { callId, signal } = parse(callSignalSchema, payload);
      const call = activeCalls.get(callId);
      if (!call || !call.accepted || (call.callerId !== me && call.calleeId !== me)) {
        throw Object.assign(new Error('This call is no longer available.'), { status: 404 });
      }
      const targetId = call.callerId === me ? call.calleeId : call.callerId;
      realtime.toUser(targetId, 'call:signal', { callId, signal });
      return {};
    }));

    // Client confirms it received messages live.
    socket.on(
      'messages:delivered',
      withAck(async (payload) => {
        const conversationId = String(payload?.conversationId || '');
        const ids = Array.isArray(payload?.messageIds) ? payload.messageIds.slice(0, 500).map(String) : [];
        await getMemberConversation(conversationId, user._id);
        const results = await markDelivered(user._id, { conversationIds: [conversationId], messageIds: ids });
        for (const r of results) realtime.toConversation(r.conversationId, 'messages:delivered', { ...r, userId: me });
        return {};
      })
    );

    socket.on(
      'conversation:read',
      withAck(async (payload) => {
        const conversation = await getMemberConversation(payload?.conversationId, user._id);
        const result = await markRead(user._id, conversation);
        realtime.toConversation(result.conversationId, 'messages:read', result);
        realtime.toUser(me, 'conversation:read', { conversationId: result.conversationId });
        return {};
      })
    );

    socket.on('disconnect', async () => {
      if (!socket.data.counted) return;
      const lastConnection = realtime.removeConnection(me);
      if (lastConnection) endCallsForUser(me);
      if (lastConnection && !isDemoAccount(user)) {
        const lastSeen = new Date();
        await User.updateOne({ _id: user._id }, { $set: { lastSeen } }).catch(() => {});
        realtime.toAll('presence', { userId: me, online: false, lastSeen });
      }
    });

    socket.join(userRoom(me));
    const conversations = await Conversation.find({ 'members.user': user._id }).select('_id');
    socket.join(conversations.map((c) => convRoom(idOf(c))));

    // The client may have gone away while we were querying.
    if (socket.disconnected) return;
    socket.data.counted = true;
    if (realtime.addConnection(me) && !isDemoAccount(user)) {
      realtime.toAll('presence', { userId: me, online: true, lastSeen: user.lastSeen });
    }

    // Anything sent while this user was offline is now delivered.
    const delivered = await markDelivered(user._id, { conversationIds: conversations.map((c) => c._id) });
    for (const d of delivered) realtime.toConversation(d.conversationId, 'messages:delivered', { ...d, userId: me });

    socket.emit('ready');
  });

  return io;
}
