import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, CameraOff, Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
import { useChat } from '../context/ChatContext';

function Media({ stream, muted, video, label }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream || null;
  }, [stream]);
  return video
    ? <video ref={ref} autoPlay playsInline muted={muted} aria-label={label} />
    : <audio ref={ref} autoPlay muted={muted} aria-label={label} />;
}

function durationLabel(startedAt, now) {
  if (!startedAt) return 'Connecting…';
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function CallOverlay() {
  const {
    call, users, conversations, currentUserId,
    acceptCall, rejectCall, endCall, toggleMicrophone, toggleCamera,
  } = useChat();
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (call.phase !== 'active') return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [call.phase]);

  const conversation = conversations.find((item) => item.id === call.conversationId);
  const peerId = conversation?.members.find((member) => member.user.id !== currentUserId)?.user.id;
  const peer = users.find((user) => user.id === peerId);
  const caller = call.caller;
  const title = call.role === 'callee' ? caller?.name || 'Incoming call' : peer?.name || 'Calling…';
  const isVideo = call.mode === 'video';
  const status = useMemo(() => {
    if (call.phase === 'incoming') return `Incoming ${isVideo ? 'video' : 'audio'} call`;
    if (call.phase === 'calling') return 'Ringing…';
    if (call.phase === 'connecting') return 'Connecting…';
    return durationLabel(call.startedAt, now);
  }, [call.phase, call.startedAt, isVideo, now]);

  if (!call.phase || call.phase === 'idle') return null;

  return (
    <div className={`call-overlay ${isVideo ? 'video-call' : ''}`} role="dialog" aria-modal="true" aria-label={`${isVideo ? 'Video' : 'Audio'} call`}>
      <div className="call-overlay-card">
        <div className="call-overlay-header">
          <div className="call-avatar">{(title || '?').slice(0, 1).toUpperCase()}</div>
          <h2>{title}</h2>
          <p>{status}</p>
        </div>
        {call.phase !== 'incoming' && (
          <div className="call-media">
            {call.localStream && <Media stream={call.localStream} muted video={isVideo} label="Your camera" />}
            {call.remoteStream && <Media stream={call.remoteStream} video={isVideo} label={`${title}'s camera`} />}
            {isVideo && !call.remoteStream && <div className="call-media-placeholder">Waiting for video…</div>}
          </div>
        )}
        {call.phase === 'incoming' ? (
          <div className="call-controls">
            <button className="call-control reject" onClick={rejectCall} aria-label="Reject call"><PhoneOff size={20} /></button>
            <button className="call-control accept" onClick={acceptCall} aria-label="Accept call"><Phone size={20} /></button>
          </div>
        ) : (
          <div className="call-controls">
            <button className={`call-control ${call.muted ? 'disabled' : ''}`} onClick={toggleMicrophone} aria-label={call.muted ? 'Unmute microphone' : 'Mute microphone'}>
              {call.muted ? <MicOff size={20} /> : <Mic size={20} />}
            </button>
            {isVideo && (
              <button className={`call-control ${call.cameraOff ? 'disabled' : ''}`} onClick={toggleCamera} aria-label={call.cameraOff ? 'Turn camera on' : 'Turn camera off'}>
                {call.cameraOff ? <CameraOff size={20} /> : <Camera size={20} />}
              </button>
            )}
            <button className="call-control reject" onClick={endCall} aria-label="End call"><PhoneOff size={20} /></button>
          </div>
        )}
      </div>
    </div>
  );
}
