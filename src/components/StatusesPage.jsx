import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, Eye, ImagePlus, Trash2, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useChat } from '../context/ChatContext';
import AvatarRing from './AvatarRing';

const REACTIONS = ['❤️', '👍', '😂', '😮', '🎉'];

export default function StatusesPage() {
  const navigate = useNavigate();
  const {
    statuses, statusesLoading, statusesError, currentUserId, createStatus, viewStatus, reactToStatus, getStatusViewers,
    deleteStatus, loadStatuses, notify,
  } = useChat();
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [active, setActive] = useState(null);
  const [viewers, setViewers] = useState([]);
  const fileRef = useRef(null);

  const grouped = useMemo(() => {
    const groups = new Map();
    for (const status of statuses) {
      const ownerId = status.author?.id;
      if (!groups.has(ownerId)) groups.set(ownerId, { author: status.author, statuses: [] });
      groups.get(ownerId).statuses.push(status);
    }
    return [...groups.values()];
  }, [statuses]);

  const pickImage = (image) => {
    if (!image) return;
    if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(image.type) || image.size > 5 * 1024 * 1024) {
      notify('Choose a JPG, PNG, GIF or WebP image up to 5 MB.');
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(image);
    setPreviewUrl(URL.createObjectURL(image));
  };

  const publish = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      await createStatus({ text, file });
      setText('');
      setFile(null);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
    } catch (error) {
      notify(error.message);
    } finally {
      setSubmitting(false);
    }
  };

  const openStatus = async (status) => {
    setActive(status);
    setViewers([]);
    if (status.author?.id === currentUserId) {
      try {
        setViewers(await getStatusViewers(status.id));
      } catch (error) {
        notify(error.message);
      }
    } else {
      try {
        const updated = await viewStatus(status.id);
        setActive(updated);
      } catch (error) {
        notify(error.message);
      }
    }
  };

  const react = async (emoji) => {
    if (!active) return;
    try {
      await reactToStatus(active.id, emoji);
      setActive((previous) => previous && {
        ...previous,
        reactions: [
          ...previous.reactions.filter((reaction) => reaction.userId !== currentUserId),
          { userId: currentUserId, emoji },
        ],
      });
    } catch (error) {
      notify(error.message);
    }
  };

  const remove = async (statusId) => {
    if (!window.confirm('Delete this status?')) return;
    try {
      await deleteStatus(statusId);
      if (active?.id === statusId) setActive(null);
    } catch (error) {
      notify(error.message);
    }
  };

  return (
    <div className="statuses-page">
      <header className="statuses-header">
        <button className="btn-ghost profile-back" onClick={() => navigate('/chat')}><ArrowLeft size={18} /> Back to chat</button>
        <button className="navbar-icon-btn" onClick={() => loadStatuses().catch((error) => notify(error.message))} aria-label="Refresh statuses" title="Refresh">↻</button>
      </header>
      <main className="statuses-container">
        <h1>Status &amp; Stories</h1>
        <p className="statuses-subtitle">Share a moment with people you chat with. Stories expire after 24 hours.</p>
        <form className="status-composer" onSubmit={publish}>
          <label className="modal-label" htmlFor="status-text">Share a text or photo status</label>
          <textarea id="status-text" className="input-field" value={text} onChange={(event) => setText(event.target.value)} maxLength={280} placeholder="What’s happening?" />
          {previewUrl && <div className="status-composer-preview"><img src={previewUrl} alt="Status preview" /><button type="button" onClick={() => { URL.revokeObjectURL(previewUrl); setPreviewUrl(''); setFile(null); }} aria-label="Remove photo"><X size={16} /></button></div>}
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden onChange={(event) => { pickImage(event.target.files?.[0]); event.target.value = ''; }} />
          <div className="status-composer-actions">
            <button type="button" className="btn btn-ghost" onClick={() => fileRef.current?.click()}><ImagePlus size={16} /> Add photo</button>
            <span>{text.length}/280</span>
            <button type="submit" className="btn btn-primary" disabled={submitting || (!text.trim() && !file)}>{submitting ? 'Sharing…' : 'Share status'}</button>
          </div>
        </form>

        <section className="status-groups" aria-label="Contacts' statuses">
          <h2>Recent statuses</h2>
          {statusesLoading ? (
            <p className="statuses-empty" role="status">Loading statuses…</p>
          ) : statusesError ? (
            <div className="statuses-empty" role="alert">
              <p>Couldn't load statuses. {statusesError}</p>
              <button type="button" className="btn btn-ghost" onClick={loadStatuses}>Try again</button>
            </div>
          ) : grouped.length === 0 ? (
            <p className="statuses-empty">No active statuses from your contacts yet.</p>
          ) : grouped.map(({ author, statuses: userStatuses }) => (
            <article className="status-group" key={author?.id}>
              <AvatarRing src={author?.avatar} alt={author?.name} size={46} />
              <div className="status-group-content">
                <h3>{author?.id === currentUserId ? 'Your status' : author?.name || 'Contact'}</h3>
                <div className="status-thumbnails">
                  {userStatuses.map((status) => (
                    <button className={`status-thumbnail ${status.viewed ? 'viewed' : ''}`} key={status.id} onClick={() => openStatus(status)}>
                      {status.imageUrl ? <img src={status.imageUrl} alt="" /> : <span>{status.text || 'Photo status'}</span>}
                      <small>{new Date(status.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>
                      {author?.id === currentUserId && <span className="status-view-count"><Eye size={12} /> {status.viewCount}</span>}
                    </button>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </section>
      </main>

      {active && (
        <div className="modal-backdrop status-viewer-backdrop" onClick={() => setActive(null)}>
          <section className="status-viewer modal-panel" role="dialog" aria-modal="true" aria-label="View status" onClick={(event) => event.stopPropagation()}>
            <header className="modal-header">
              <div className="status-viewer-author"><AvatarRing src={active.author?.avatar} alt={active.author?.name} size={34} /><strong>{active.author?.name}</strong></div>
              <button className="navbar-icon-btn" onClick={() => setActive(null)} aria-label="Close status"><X size={18} /></button>
            </header>
            <div className="status-viewer-content">
              {active.imageUrl && <img src={active.imageUrl} alt="Status" />}
              {active.text && <p>{active.text}</p>}
            </div>
            {active.author?.id === currentUserId ? (
              <div className="status-viewer-bottom">
                <div className="status-viewers-heading"><Eye size={16} /> {active.viewCount} views</div>
                <ul className="status-viewers-list">
                  {viewers.map((viewer) => <li key={viewer.id}><AvatarRing src={viewer.avatar} alt={viewer.name} size={28} /><span>{viewer.name}</span><small>{new Date(viewer.viewedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small></li>)}
                  {viewers.length === 0 && <li className="status-no-viewers">No views yet</li>}
                </ul>
                <button className="btn btn-ghost status-delete" onClick={() => remove(active.id)}><Trash2 size={15} /> Delete status</button>
              </div>
            ) : (
              <div className="status-reaction-row">
                {REACTIONS.map((emoji) => <button key={emoji} onClick={() => react(emoji)} aria-label={`React ${emoji}`}>{emoji}</button>)}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
