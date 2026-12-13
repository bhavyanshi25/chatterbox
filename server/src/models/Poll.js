import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const pollSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: 'Conversation', required: true },
    creator: { type: ObjectId, ref: 'User', required: true },
    question: { type: String, required: true, trim: true, maxlength: 240 },
    options: {
      type: [{ text: { type: String, required: true, trim: true, maxlength: 100 } }],
      validate: [(options) => options.length >= 2 && options.length <= 8, 'Polls need 2 to 8 options.'],
    },
    votes: {
      type: [{ user: { type: ObjectId, ref: 'User', required: true }, optionIndex: { type: Number, required: true } }],
      default: [],
    },
  },
  { timestamps: true }
);

pollSchema.index({ conversation: 1, createdAt: -1 });

export const Poll = mongoose.model('Poll', pollSchema);
