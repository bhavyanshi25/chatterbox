import { initialsAvatar } from '../utils/avatar';

export default function AvatarRing({ src, alt, online, size = 44, showStatus = true }) {
  const fallbackSrc = initialsAvatar(alt || '?');

  return (
    <div
      className={`avatar-ring-wrap ${online ? 'online' : 'offline'}`}
      style={{ width: size + 6, height: size + 6 }}
    >
      <img
        src={src || fallbackSrc}
        alt={alt}
        className="avatar avatar-ring-img"
        style={{ width: size, height: size }}
        onError={(event) => {
          if (event.currentTarget.src !== fallbackSrc) event.currentTarget.src = fallbackSrc;
        }}
      />
      {showStatus && (
        <span
          className={`avatar-status-dot ${online ? 'online' : 'offline'}`}
          title={online ? 'Online' : 'Offline'}
        />
      )}
    </div>
  );
}
