import { useCallback, useRef, useState } from 'react';

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

export function useWebRtcCall(socketRef, notify) {
  const [call, setCall] = useState({ phase: 'idle' });
  const callRef = useRef(null);
  const peerRef = useRef(null);

  const cleanup = useCallback(() => {
    const peer = peerRef.current;
    if (peer) {
      peer.ontrack = null;
      peer.onicecandidate = null;
      peer.onconnectionstatechange = null;
      peer.close();
    }
    peerRef.current = null;
    const active = callRef.current;
    active?.localStream?.getTracks().forEach((track) => track.stop());
    callRef.current = null;
    setCall({ phase: 'idle' });
  }, []);

  const getMedia = useCallback(async (mode) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Your browser does not support audio/video calling.');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: mode === 'video' ? { facingMode: 'user' } : false,
      });
    } catch (error) {
      if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
        const devices = mode === 'video' ? 'camera and microphone' : 'microphone';
        throw new Error(`Access to your ${devices} is blocked. Allow it in your browser's site settings for localhost:5173, then reload ChatterBox. Check your operating system's privacy settings too.`, { cause: error });
      }
      throw error;
    }
  }, []);

  const makePeer = useCallback((active) => {
    const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    peerRef.current = peer;
    for (const track of active.localStream.getTracks()) peer.addTrack(track, active.localStream);
    peer.ontrack = (event) => {
      active.remoteStream = event.streams[0] || new MediaStream([event.track]);
      setCall((previous) => ({ ...previous, remoteStream: active.remoteStream }));
    };
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        socketRef.current?.emit('call:signal', {
          callId: active.callId,
          signal: event.candidate.toJSON(),
        });
      }
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed') {
        socketRef.current?.emit('call:reject', { callId: active.callId });
        notify('The call could not connect. Check your network and try again.');
        cleanup();
      }
      if (peer.connectionState === 'connected') {
        setCall((previous) => ({
          ...previous,
          phase: 'active',
          startedAt: previous.startedAt || Date.now(),
        }));
      }
    };
    return peer;
  }, [cleanup, notify, socketRef]);

  const applySignal = useCallback(async ({ callId, signal }) => {
    const active = callRef.current;
    if (!active || active.callId !== callId) return;
    try {
      let peer = peerRef.current;
      if (signal.type === 'offer') {
        if (active.role !== 'callee') return;
        peer = peer || makePeer(active);
        await peer.setRemoteDescription(signal);
        for (const candidate of active.pendingCandidates.splice(0)) await peer.addIceCandidate(candidate);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        socketRef.current?.emit('call:signal', { callId, signal: peer.localDescription });
      } else if (signal.type === 'answer') {
        if (active.role !== 'caller' || !peer) return;
        await peer.setRemoteDescription(signal);
        for (const candidate of active.pendingCandidates.splice(0)) await peer.addIceCandidate(candidate);
      } else if (signal.candidate) {
        if (!peer?.remoteDescription) active.pendingCandidates.push(signal);
        else await peer.addIceCandidate(signal);
      }
    } catch (error) {
      notify(error.message || 'The call connection failed.');
      socketRef.current?.emit('call:reject', { callId });
      cleanup();
    }
  }, [cleanup, makePeer, notify, socketRef]);

  const onAccepted = useCallback(async ({ callId }) => {
    const active = callRef.current;
    if (!active || active.callId !== callId || active.role !== 'caller') return;
    try {
      setCall((previous) => ({ ...previous, phase: 'connecting', startedAt: Date.now() }));
      const peer = makePeer(active);
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      socketRef.current?.emit('call:signal', { callId, signal: peer.localDescription });
    } catch (error) {
      notify(error.message || 'Could not start the call.');
      socketRef.current?.emit('call:reject', { callId });
      cleanup();
    }
  }, [cleanup, makePeer, notify, socketRef]);

  const startCall = useCallback(async (conversationId, mode) => {
    if (callRef.current) {
      notify('Finish the current call before starting another.');
      return;
    }
    const callId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let localStream;
    try {
      localStream = await getMedia(mode);
      const ack = await socketRef.current?.timeout(5000).emitWithAck('call:invite', {
        callId,
        conversationId,
        mode,
      });
      if (!ack?.ok) throw new Error(ack?.error || 'Could not start the call.');
      callRef.current = { callId, conversationId, mode, localStream, role: 'caller', pendingCandidates: [] };
      setCall({ phase: 'calling', callId, conversationId, mode, localStream, role: 'caller' });
    } catch (error) {
      localStream?.getTracks().forEach((track) => track.stop());
      notify(error.message || 'Could not access your microphone or camera.');
    }
  }, [getMedia, notify, socketRef]);

  const acceptCall = useCallback(async () => {
    const incoming = callRef.current;
    if (!incoming || incoming.role !== 'callee' || incoming.phase !== 'incoming') return;
    let localStream;
    try {
      localStream = await getMedia(incoming.mode);
      incoming.localStream = localStream;
      const ack = await socketRef.current?.timeout(5000).emitWithAck('call:accept', { callId: incoming.callId });
      if (!ack?.ok) throw new Error(ack?.error || 'This call is no longer available.');
      incoming.phase = 'connecting';
      setCall({ ...incoming, phase: 'connecting', localStream, startedAt: Date.now() });
    } catch (error) {
      localStream?.getTracks().forEach((track) => track.stop());
      notify(error.message || 'Could not accept the call.');
      socketRef.current?.emit('call:reject', { callId: incoming.callId });
      cleanup();
    }
  }, [cleanup, getMedia, notify, socketRef]);

  const rejectCall = useCallback(() => {
    const active = callRef.current;
    if (active) socketRef.current?.emit('call:reject', { callId: active.callId });
    cleanup();
  }, [cleanup, socketRef]);

  const toggleMicrophone = useCallback(() => {
    const stream = callRef.current?.localStream;
    if (!stream) return;
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setCall((previous) => ({ ...previous, muted: !track.enabled }));
  }, []);

  const toggleCamera = useCallback(() => {
    const stream = callRef.current?.localStream;
    const track = stream?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setCall((previous) => ({ ...previous, cameraOff: !track.enabled }));
  }, []);

  const onIncoming = useCallback((incoming) => {
    if (callRef.current) {
      socketRef.current?.emit('call:reject', { callId: incoming.callId });
      return;
    }
    callRef.current = {
      ...incoming,
      role: 'callee',
      phase: 'incoming',
      pendingCandidates: [],
    };
    setCall({ ...callRef.current });
  }, [socketRef]);

  const onEnded = useCallback(({ callId, reason }) => {
    if (callRef.current?.callId !== callId) return;
    cleanup();
    if (reason === 'rejected') notify('Your call was declined.');
    else if (reason === 'missed') notify('Your call was not answered.');
    else if (reason === 'disconnected') notify('The other person disconnected.');
  }, [cleanup, notify]);

  const onDisconnect = useCallback(() => {
    if (!callRef.current) return;
    cleanup();
    notify('The call ended because your connection was lost.');
  }, [cleanup, notify]);

  const bindSocket = useCallback((socket) => {
    socket.on('call:incoming', onIncoming);
    socket.on('call:accepted', onAccepted);
    socket.on('call:signal', applySignal);
    socket.on('call:ended', onEnded);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('call:incoming', onIncoming);
      socket.off('call:accepted', onAccepted);
      socket.off('call:signal', applySignal);
      socket.off('call:ended', onEnded);
      socket.off('disconnect', onDisconnect);
    };
  }, [applySignal, onAccepted, onDisconnect, onEnded, onIncoming]);

  return {
    call,
    bindSocket,
    startCall,
    acceptCall,
    rejectCall,
    endCall: rejectCall,
    toggleMicrophone,
    toggleCamera,
  };
}
