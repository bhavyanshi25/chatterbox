import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const statusSchema = new mongoose.Schema(
  {
    author: { type: ObjectId, ref: 'User', required: true },
    text: { type: String, trim: true, maxlength: 280, default: '' },
    image: { type: Buffer, default: null },
    imageType: { type: String, enum: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'], default: null },
    viewers: {
      type: [{ user: { type: ObjectId, ref: 'User' }, viewedAt: { type: Date, default: Date.now } }],
      default: [],
    },
    reactions: {
      type: [{ user: { type: ObjectId, ref: 'User' }, emoji: { type: String, maxlength: 8 } }],
      default: [],
    },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

statusSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
statusSchema.index({ author: 1, createdAt: -1 });

export const Status = mongoose.model('Status', statusSchema);
