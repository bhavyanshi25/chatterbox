import { Router } from 'express';
import multer from 'multer';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Conversation } from '../models/Conversation.js';
import { Status } from '../models/Status.js';
import { parse } from '../middleware/validate.js';
import { ALLOWED_IMAGE_TYPES, detectImageType } from '../utils/imageType.js';
import { badRequest, forbidden, HttpError, notFound } from '../utils/errors.js';

const statusSchema = z.object({ text: z.string().trim().max(280).default('') }).strict();
const reactionSchema = z.object({ emoji: z.enum(['👍', '❤️', '😂', '😮', '😢', '🎉', '🔥', '🙏']) });
const idOf = (value) => String(value?._id ?? value);

async function canViewStatuses(userId, ownerId) {
  if (String(userId) === String(ownerId)) return true;
  return Conversation.exists({
    'members.user': { $all: [userId, ownerId] },
  });
}

function serializeStatus(status, viewerId, includeViewers = false) {
  const views = status.viewers || [];
  return {
    id: idOf(status),
    author: status.author ? { id: idOf(status.author), name: status.author.name, avatar: status.author.avatar } : null,
    text: status.text,
    imageUrl: status.imageType ? `/api/statuses/${idOf(status)}/image` : null,
    createdAt: status.createdAt,
    expiresAt: status.expiresAt,
    viewed: views.some((view) => idOf(view.user) === String(viewerId)),
    viewCount: views.length,
    reactions: (status.reactions || []).map((reaction) => ({
      userId: idOf(reaction.user),
      emoji: reaction.emoji,
    })),
    viewers: includeViewers
      ? views.map((view) => ({
          id: idOf(view.user),
          name: view.user?.name || 'Unknown',
          avatar: view.user?.avatar || '',
          viewedAt: view.viewedAt,
        }))
      : undefined,
  };
}

export function statusesRouter(config, realtime) {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1, fields: 2 },
  }).single('image');

  const runUpload = (req, res) =>
    new Promise((resolve, reject) => {
      upload(req, res, (err) => {
        if (!err) return resolve();
        if (err.code === 'LIMIT_FILE_SIZE') {
          return reject(new HttpError(413, `Images can be at most ${config.maxUploadBytes / (1024 * 1024)} MB.`));
        }
        if (err instanceof multer.MulterError) return reject(badRequest('Invalid upload.'));
        reject(err);
      });
    });

  router.get('/', async (req, res) => {
    const conversations = await Conversation.find({ 'members.user': req.user._id }).select('members.user');
    const contactIds = new Set([idOf(req.user)]);
    conversations.forEach((conversation) => conversation.members.forEach((member) => contactIds.add(idOf(member.user))));
    const statuses = await Status.find({
      author: { $in: [...contactIds] },
      expiresAt: { $gt: new Date() },
    })
      .select('-image')
      .sort({ createdAt: -1 })
      .populate('author', 'name avatar')
      .populate('viewers.user', 'name avatar');
    res.json({ statuses: statuses.map((status) => serializeStatus(status, req.user._id)) });
  });

  router.post('/', async (req, res) => {
    await runUpload(req, res);
    const { text } = parse(statusSchema, req.body);
    let image = null;
    let imageType = null;
    if (req.file) {
      if (!ALLOWED_IMAGE_TYPES.includes(req.file.mimetype)) {
        throw new HttpError(415, 'Only JPG, PNG, GIF or WebP images can be used in a status.');
      }
      const detected = detectImageType(req.file.buffer);
      if (!detected) throw new HttpError(415, "That file isn't a valid JPG, PNG, GIF or WebP image.");
      image = req.file.buffer;
      imageType = detected.mime;
    }
    if (!text && !image) throw badRequest('Add text or choose an image for your status.');

    const status = await Status.create({
      author: req.user._id,
      text,
      image,
      imageType,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    await status.populate('author', 'name avatar');
    const conversationIds = await Conversation.find({ 'members.user': req.user._id }).distinct('_id');
    const recipients = await Conversation.find({ _id: { $in: conversationIds } }).distinct('members.user');
    const payload = serializeStatus(status, req.user._id);
    for (const recipientId of recipients) {
      realtime.toUser(idOf(recipientId), 'status:new', payload);
    }
    res.status(201).json({ status: payload });
  });

  router.get('/:id/image', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound('Status not found.');
    const status = await Status.findOne({ _id: req.params.id, expiresAt: { $gt: new Date() } });
    if (!status || !(await canViewStatuses(req.user._id, status.author))) throw notFound('Status not found.');
    if (!status.image || !status.imageType) throw notFound('Status image not found.');
    res.set({
      'Content-Type': status.imageType,
      'Content-Length': String(status.image.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    });
    res.send(status.image);
  });

  router.post('/:id/view', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound('Status not found.');
    const status = await Status.findOneAndUpdate(
      { _id: req.params.id, expiresAt: { $gt: new Date() }, 'viewers.user': { $ne: req.user._id } },
      { $push: { viewers: { user: req.user._id } } },
      { returnDocument: 'after' }
    )
      .populate('author', 'name avatar')
      .populate('viewers.user', 'name avatar');
    const viewedStatus = status || await Status.findOne({
      _id: req.params.id,
      expiresAt: { $gt: new Date() },
    }).populate('author', 'name avatar').populate('viewers.user', 'name avatar');
    if (!viewedStatus || !(await canViewStatuses(req.user._id, viewedStatus.author._id))) throw notFound('Status not found.');
    if (idOf(viewedStatus.author) === idOf(req.user)) {
      res.json({ status: serializeStatus(viewedStatus, req.user._id, true) });
      return;
    }
    if (status) realtime.toUser(idOf(status.author), 'status:viewed', {
      statusId: idOf(status),
      user: { id: idOf(req.user), name: req.user.name, avatar: req.user.avatar },
    });
    res.json({ status: serializeStatus(viewedStatus, req.user._id) });
  });

  router.get('/:id/viewers', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound('Status not found.');
    const status = await Status.findOne({
      _id: req.params.id,
      author: req.user._id,
      expiresAt: { $gt: new Date() },
    }).populate('author', 'name avatar').populate('viewers.user', 'name avatar');
    if (!status) throw notFound('Status not found.');
    res.json({ status: serializeStatus(status, req.user._id, true) });
  });

  router.post('/:id/reactions', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound('Status not found.');
    const { emoji } = parse(reactionSchema, req.body);
    const status = await Status.findOne({ _id: req.params.id, expiresAt: { $gt: new Date() } });
    if (!status || !(await canViewStatuses(req.user._id, status.author))) throw notFound('Status not found.');
    if (idOf(status.author) === idOf(req.user)) throw forbidden('You cannot react to your own status.');
    status.reactions = status.reactions.filter((reaction) => idOf(reaction.user) !== idOf(req.user));
    status.reactions.push({ user: req.user._id, emoji });
    await status.save();
    const payload = {
      statusId: idOf(status),
      reaction: { userId: idOf(req.user), emoji },
    };
    const recipients = await Conversation.find({ 'members.user': status.author }).distinct('members.user');
    for (const recipientId of recipients) realtime.toUser(idOf(recipientId), 'status:reaction', payload);
    res.json(payload);
  });

  router.delete('/:id', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound('Status not found.');
    const status = await Status.findOneAndDelete({ _id: req.params.id, author: req.user._id });
    if (!status) throw notFound('Status not found.');
    res.status(204).end();
  });

  return router;
}
