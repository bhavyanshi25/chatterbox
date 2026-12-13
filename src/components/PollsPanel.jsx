import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Plus, X } from 'lucide-react';
import { useChat } from '../context/ChatContext';

export default function PollsPanel({ conversation }) {
  const { pollsByConversation, loadPolls, createPoll, votePoll, notify, currentUserId } = useChat();
  const polls = pollsByConversation[conversation.id];
  const [composerOpen, setComposerOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [saving, setSaving] = useState(false);
  const [votingId, setVotingId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const refreshPolls = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      await loadPolls(conversation.id);
    } catch (error) {
      setLoadError(error.message);
      notify(error.message);
    } finally {
      setLoading(false);
    }
  }, [conversation.id, loadPolls, notify]);

  useEffect(() => {
    if (polls === undefined) {
      loadPolls(conversation.id).catch((error) => {
        setLoadError(error.message);
        notify(error.message);
      });
    }
  }, [conversation.id, loadPolls, notify, polls]);

  const submitPoll = async (event) => {
    event.preventDefault();
    const cleanOptions = options.map((option) => option.trim()).filter(Boolean);
    if (!question.trim() || cleanOptions.length < 2) {
      notify('Add a question and at least two options.');
      return;
    }
    setSaving(true);
    try {
      await createPoll(conversation.id, question.trim(), cleanOptions);
      setQuestion('');
      setOptions(['', '']);
      setComposerOpen(false);
    } catch (error) {
      notify(error.message);
    } finally {
      setSaving(false);
    }
  };

  const castVote = async (pollId, optionIndex) => {
    setVotingId(pollId);
    try {
      await votePoll(pollId, optionIndex);
    } catch (error) {
      notify(error.message);
    } finally {
      setVotingId(null);
    }
  };

  return (
    <section className="polls-panel" aria-label="Group polls">
      <div className="polls-panel-heading">
        <span><BarChart3 size={16} /> Group polls</span>
        <button className="btn btn-ghost poll-create-toggle" onClick={() => setComposerOpen((open) => !open)}>
          {composerOpen ? <X size={15} /> : <Plus size={15} />}
          {composerOpen ? 'Close' : 'Create poll'}
        </button>
      </div>

      {composerOpen && (
        <form className="poll-composer" onSubmit={submitPoll}>
          <input
            className="input-field"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Ask a question"
            maxLength={240}
            required
          />
          {options.map((option, index) => (
            <div className="poll-option-edit" key={index}>
              <input
                className="input-field"
                value={option}
                onChange={(event) => setOptions((previous) => previous.map((value, i) => i === index ? event.target.value : value))}
                placeholder={`Option ${index + 1}`}
                maxLength={100}
              />
              {options.length > 2 && (
                <button type="button" className="navbar-icon-btn" onClick={() => setOptions((previous) => previous.filter((_, i) => i !== index))} aria-label="Remove option">
                  <X size={15} />
                </button>
              )}
            </div>
          ))}
          <div className="poll-composer-actions">
            {options.length < 8 && (
              <button type="button" className="btn btn-ghost" onClick={() => setOptions((previous) => [...previous, ''])}>
                <Plus size={14} /> Add option
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Creating…' : 'Create poll'}
            </button>
          </div>
        </form>
      )}

      {polls === undefined && loadError ? (
        <div className="polls-empty" role="alert">
          <p>Couldn't load polls. {loadError}</p>
          <button type="button" className="btn btn-ghost" onClick={refreshPolls} disabled={loading}>
            {loading ? 'Loading…' : 'Try again'}
          </button>
        </div>
      ) : polls === undefined ? (
        <p className="polls-empty" role="status">Loading polls…</p>
      ) : polls.length === 0 ? (
        <p className="polls-empty">No polls yet. Create one for your group.</p>
      ) : (
        <div className="poll-list">
          {polls.map((poll) => {
            const hasVoted = poll.myVote !== null;
            const showResults = poll.totalVotes > 0;
            return (
              <article className="poll-card" key={poll.id}>
                <h3>{poll.question}</h3>
                <div className="poll-options">
                  {poll.options.map((option) => {
                    const percent = poll.totalVotes ? Math.round((option.votes / poll.totalVotes) * 100) : 0;
                    return (
                      <button
                        key={option.index}
                        type="button"
                        className={`poll-option ${hasVoted && poll.myVote === option.index ? 'selected' : ''}`}
                        onClick={() => !hasVoted && castVote(poll.id, option.index)}
                        disabled={hasVoted || votingId === poll.id}
                      >
                        {showResults && <span className="poll-option-result" style={{ width: `${percent}%` }} />}
                        <span className="poll-option-text">{option.text}</span>
                        {showResults && <span className="poll-option-percent">{percent}%</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="poll-card-footer">
                  <span>{poll.totalVotes} {poll.totalVotes === 1 ? 'vote' : 'votes'}</span>
                  {poll.creatorId === currentUserId && <span>Your poll</span>}
                </div>
                <p className="poll-voting-hint">
                  {hasVoted
                    ? 'You have voted. Other group members can vote once from their own accounts.'
                    : 'Choose one option to vote. Each group member can vote once from their own account.'}
                </p>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
