import React, { useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  Camera,
  CheckCheck,
  ChevronLeft,
  CircleDashed,
  Image as ImageIcon,
  LogOut,
  MessageCircle,
  Mic,
  MoreVertical,
  Pause,
  Pencil,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Pin,
  Play,
  Plus,
  Reply,
  Forward,
  Search,
  Send,
  Settings,
  Smile,
  Star,
  Trash2,
  Bell,
  BellOff,
  User,
  Video,
  X,
} from 'lucide-react';
import { api, API_BASE, formatClock, formatRelativeTime, getToken, setToken } from './api.js';
import { decryptPayloadForSender, encryptPayload, ensureIdentity, isE2eeText } from './crypto.js';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'work', label: 'Work' },
  { id: 'groups', label: 'Groups' },
  { id: 'communities', label: 'Communities' },
];

const QUICK_EMOJIS = ['🔥', '❤️', '😂', '👍', '😍'];

const EMOJI_PICKER = [
  '😀', '😂', '😍', '🥰', '😘', '😎', '🤩', '😢',
  '😡', '🤔', '👍', '👎', '👏', '🙏', '🔥', '❤️',
  '💯', '🎉', '🍕', '☕', '🌹', '✨', '💪', '🙌',
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderMessageText(text, highlight = '') {
  if (!text) return null;
  const renderPlain = (seg, keyPrefix) => {
    if (!highlight) return <React.Fragment key={keyPrefix}>{seg}</React.Fragment>;
    const parts = seg.split(new RegExp(`(${escapeRegExp(highlight)})`, 'gi'));
    return parts.map((p, i) =>
      p.toLowerCase() === highlight.toLowerCase() ? (
        <mark key={`${keyPrefix}-${i}`} className="highlight-mark">{p}</mark>
      ) : (
        <React.Fragment key={`${keyPrefix}-${i}`}>{p}</React.Fragment>
      )
    );
  };
  return text.split(/(@\w+)/g).map((part, idx) =>
    part.startsWith('@') ? (
      <span key={idx} className="mention">
        {part}
      </span>
    ) : (
      renderPlain(part, idx)
    )
  );
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function snippetOf(m) {
  if (!m) return '';
  if (m._undecryptable) return '🔒 Encrypted message';
  if (m.text) return m.text;
  if (m.type === 'voice') return '🎤 Voice message';
  if (m.type === 'image' || m.media_urls?.length) return 'Photo';
  return '';
}

// Downscale an image file to a JPEG data URL so uploads stay small
// (important for the APK / free-tier hosting).
async function downscaleImageFile(file, maxDim = 1280) {
  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = objUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function VoiceBubble({ msg, isMine }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [realDur, setRealDur] = useState(0);
  const src = msg.media_urls?.[0] || '';
  const dur = realDur || msg.duration || 0;
  const bars = useMemo(
    () =>
      Array.from({ length: 26 }, (_, i) => {
        const v = Math.abs(Math.sin(i * 1.35 + (msg.created_at || i) % 7));
        return 5 + Math.round(v * 15);
      }),
    [msg.created_at]
  );

  useEffect(() => {
    return () => {
      try { audioRef.current?.pause(); } catch { /* ignore */ }
    };
  }, []);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      a.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  return (
    <div className={`bubble ${msg.sender_id === undefined ? '' : ''} voice-bubble`} style={{ maxWidth: '100%' }}>
      <button type="button" className="voice-play" onClick={(e) => { e.stopPropagation(); toggle(); }} aria-label="Play voice message">
        {playing ? <Pause size={15} /> : <Play size={15} />}
      </button>
      <div className="wave-bars">
        {bars.map((h, i) => (
          <span key={i} className={`wave-bar ${progress >= i / bars.length ? 'played' : ''}`} style={{ height: h }} />
        ))}
      </div>
      <span className="voice-dur">{formatDuration(dur)}</span>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => setRealDur(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          if (a.duration) setProgress(a.currentTime / a.duration);
        }}
        onEnded={() => { setPlaying(false); setProgress(0); }}
      />
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ name: '', username: '', password: '' });
  const [authError, setAuthError] = useState('');

  const [tab, setTab] = useState('chats'); // chats | calls | updates | profile
  const [chats, setChats] = useState([]);
  const [stories, setStories] = useState([]);
  const [calls, setCalls] = useState([]);
  const [users, setUsers] = useState([]);

  const [activeFilter, setActiveFilter] = useState('all');
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [activeChatId, setActiveChatId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [composer, setComposer] = useState('');
  const [typingUser, setTypingUser] = useState(null);

  const [activeStory, setActiveStory] = useState(null);
  const [showNewChat, setShowNewChat] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [showNewStory, setShowNewStory] = useState(false);
  const [storyForm, setStoryForm] = useState({ media_url: '', caption: '' });
  const [profileForm, setProfileForm] = useState({ name: '', bio: '', phone: '', status: 'online' });
  const [profileSaved, setProfileSaved] = useState(false);
  const [toast, setToast] = useState('');

  // Feature batch: reply / edit / delete / forward, media, voice, search
  const [replyTo, setReplyTo] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [activeMsgId, setActiveMsgId] = useState(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);
  const [pendingMedia, setPendingMedia] = useState([]);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [forwardMsg, setForwardMsg] = useState(null);
  const [previewImage, setPreviewImage] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('mpc_sound') !== '0');
  const [notifOn, setNotifOn] = useState(() => localStorage.getItem('mpc_notif') === '1');
  const [decryptedPreviews, setDecryptedPreviews] = useState({});

  const socketRef = useRef(null);
  const messagesEndRef = useRef(null);
  const typingTimerRef = useRef(null);
  const identityRef = useRef(null);
  const activeChatIdRef = useRef(null);
  const usersRef = useRef([]);
  const chatsRef = useRef([]);
  const fileInputRef = useRef(null);
  const storyFileRef = useRef(null);
  const avatarFileRef = useRef(null);
  const composerInputRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const recChunksRef = useRef([]);
  const recSecondsRef = useRef(0);
  const recTimerRef = useRef(null);
  const recSendRef = useRef(false);
  const recChatRef = useRef(null);
  const audioCtxRef = useRef(null);

  useEffect(() => { activeChatIdRef.current = activeChatId; }, [activeChatId]);
  useEffect(() => { usersRef.current = users; }, [users]);
  useEffect(() => { chatsRef.current = chats; }, [chats]);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) || null,
    [chats, activeChatId]
  );

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2200);
  };

  // ---- E2EE identity + message crypto ----
  const bootstrapIdentity = async (uid) => {
    try {
      const identity = await ensureIdentity(uid);
      if (!identity) return;
      identityRef.current = { ...identity, myUserId: uid };
      await api('/users/me/public-key', {
        method: 'PUT',
        body: JSON.stringify({ publicKey: JSON.stringify(identity.publicKeyJwk) }),
      });
    } catch {
      // Encryption is best-effort: without a key we fall back to plaintext.
    }
  };

  const findPublicKeyJwk = (uid, extraUsers = []) => {
    const identity = identityRef.current;
    if (identity && uid === identity.myUserId) return identity.publicKeyJwk;
    const pools = [extraUsers, usersRef.current, chatsRef.current.flatMap((c) => c.members || [])];
    for (const pool of pools) {
      const hit = (pool || []).find((u) => u.id === uid && u.public_key);
      if (hit) {
        try { return JSON.parse(hit.public_key); } catch { return null; }
      }
    }
    return null;
  };

  const decryptMessage = async (msg, extraUsers = []) => {
    if (!msg || msg.deleted || !isE2eeText(msg.text)) return msg;
    try {
      const identity = identityRef.current;
      if (!identity) throw new Error('identity not ready');
      const senderPub = findPublicKeyJwk(msg.sender_id, extraUsers);
      if (!senderPub) throw new Error('sender public key missing');
      const payload = await decryptPayloadForSender(msg.text, identity, senderPub);
      return {
        ...msg,
        _e2ee: true,
        _undecryptable: false,
        text: payload.text || '',
        media_urls: payload.media || [],
        type: payload.kind || msg.type || 'text',
        duration: payload.duration || msg.duration || 0,
        _quote: payload.quote || null,
        _forwarded: Boolean(payload.forwarded),
      };
    } catch {
      return { ...msg, _e2ee: true, _undecryptable: true, text: '🔒 Encrypted message', media_urls: [] };
    }
  };

  const decryptMessages = async (list, extraUsers = []) =>
    Promise.all((list || []).map((m) => decryptMessage(m, extraUsers)));

  const refreshPreviews = async (chatList) => {
    try {
      const entries = await Promise.all(
        (chatList || []).map(async (c) => {
          const lm = c.last_message;
          if (!lm || lm.deleted || !isE2eeText(lm.text)) return null;
          const dec = await decryptMessage(lm, c.members || []);
          return dec._undecryptable ? null : [c.id, dec];
        })
      );
      const hits = entries.filter(Boolean);
      if (hits.length) {
        setDecryptedPreviews((prev) => {
          const next = { ...prev };
          hits.forEach(([id, dec]) => { next[id] = dec; });
          return next;
        });
      }
    } catch {
      // previews are cosmetic — ignore failures
    }
  };

  const encryptForMembers = async (members, payload) => {
    const identity = identityRef.current;
    if (!identity || !members?.length) return null;
    const recipients = members.map((m) =>
      m.id === identity.myUserId && !m.public_key
        ? { ...m, public_key: JSON.stringify(identity.publicKeyJwk) }
        : m
    );
    return encryptPayload(payload, identity, recipients);
  };

  const sendPayload = async ({ chatId, members, kind = 'text', text = '', media = [], duration = 0, reply = null, forwarded = false }) => {
    const quote = reply
      ? { sender: reply.sender_name || 'Someone', text: snippetOf(reply), kind: reply.type || 'text' }
      : null;
    const payload = { kind, text, media, duration, quote, forwarded };
    const blob = await encryptForMembers(members, payload);
    const body = blob
      ? { text: blob, media_urls: [], type: kind, duration, reply_to_id: reply?.id || null, forwarded }
      : { text, media_urls: media, type: kind, duration, reply_to_id: reply?.id || null, forwarded };
    const res = await api(`/chats/${chatId}/messages`, { method: 'POST', body: JSON.stringify(body) });
    return res.message;
  };

  const playPop = () => {
    if (localStorage.getItem('mpc_sound') === '0') return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtxRef.current = audioCtxRef.current || new Ctx();
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(620, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.18);
    } catch {
      // sound is decorative — ignore
    }
  };

  const maybeNotify = (raw, displayMsg) => {
    try {
      if (localStorage.getItem('mpc_notif') !== '1') return;
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      if (!document.hidden && raw.chat_id === activeChatIdRef.current) return;
      const body = displayMsg._undecryptable
        ? 'New encrypted message'
        : displayMsg.text || (displayMsg.type === 'voice' ? '🎤 Voice message' : displayMsg.type === 'image' ? 'Photo' : 'New message');
      new Notification(displayMsg.sender_name || raw.sender_name || 'MaxPopChat', { body });
    } catch {
      // notifications are best-effort
    }
  };

  // Initial auth check
  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    api('/auth/me')
      .then((res) => {
        setUser(res.user);
        setProfileForm({
          name: res.user.name || '',
          bio: res.user.bio || '',
          phone: res.user.phone || '',
          status: res.user.status || 'online',
        });
      })
      .catch(() => {
        setToken(null);
      })
      .finally(() => setAuthLoading(false));
  }, []);

  // Load workspace data when authenticated
  const refreshAll = async () => {
    try {
      const [cRes, sRes, clRes, uRes] = await Promise.all([
        api('/chats'),
        api('/stories'),
        api('/calls'),
        api('/users'),
      ]);
      setChats(cRes.chats || []);
      setStories(sRes.stories || []);
      setCalls(clRes.calls || []);
      setUsers(uRes.users || []);
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    if (!user) return;
    refreshAll();

    const socket = io(API_BASE || '/', {
      auth: { token: getToken() },
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('message:new', async (raw) => {
      const msg = await decryptMessage(raw);
      const myId = identityRef.current?.myUserId;
      if (raw.sender_id !== myId && !raw.deleted) {
        playPop();
        maybeNotify(raw, msg);
      }
      setMessages((prev) => {
        if (raw.chat_id !== activeChatId) return prev;
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, msg];
      });
      refreshAll();
    });

    socket.on('message:updated', async (raw) => {
      const msg = await decryptMessage(raw);
      setMessages((prev) => prev.map((m) => (m.id === raw.id ? { ...m, ...msg } : m)));
    });

    socket.on('message:deleted', ({ id }) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === id ? { ...m, deleted: true, text: '', media_urls: [], reactions: [], _quote: null } : m
        )
      );
      setActiveMsgId((cur) => (cur === id ? null : cur));
      setEditingId((cur) => (cur === id ? null : cur));
    });

    socket.on('message:reaction', ({ id, reactions }) => {
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, reactions } : m)));
    });

    socket.on('chat:updated', () => {
      refreshAll();
    });

    socket.on('presence:update', ({ userId, online }) => {
      setChats((prev) =>
        prev.map((c) => {
          if (!c.is_group && c.members.some((m) => m.id === userId)) {
            return { ...c, online };
          }
          return c;
        })
      );
    });

    socket.on('typing', ({ chatId, userId, isTyping }) => {
      if (chatId === activeChatId && userId !== user.id) {
        setTypingUser(isTyping ? userId : null);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user, activeChatId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, typingUser]);

  // Open a chat
  const openChat = async (chatId) => {
    setActiveChatId(chatId);
    setTypingUser(null);
    setReplyTo(null);
    setEditingId(null);
    setActiveMsgId(null);
    setDeleteConfirmId(null);
    setPendingMedia([]);
    setEmojiOpen(false);
    setChatSearchOpen(false);
    setChatQuery('');
    setHeaderMenuOpen(false);
    socketRef.current?.emit('chat:join', chatId);
    try {
      if (!identityRef.current && user) await bootstrapIdentity(user.id);
      const res = await api(`/chats/${chatId}/messages`);
      const chat = chatsRef.current.find((c) => c.id === chatId);
      setMessages(await decryptMessages(res.messages || [], chat?.members || []));
      await api(`/chats/${chatId}/read`, { method: 'POST' });
      setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, unread_count: 0 } : c)));
    } catch {
      showToast('Could not load messages');
    }
  };

  // Send message (text and/or pending photos), encrypted when possible
  const handleSend = async (e) => {
    e?.preventDefault();
    const text = composer.trim();
    if ((!text && pendingMedia.length === 0) || !activeChatId || !activeChat) return;
    const payload = {
      chatId: activeChatId,
      members: activeChat.members,
      kind: pendingMedia.length ? 'image' : 'text',
      text,
      media: pendingMedia,
      reply: replyTo,
    };
    setComposer('');
    setPendingMedia([]);
    setReplyTo(null);
    setEmojiOpen(false);
    socketRef.current?.emit('typing', { chatId: activeChatId, isTyping: false });
    try {
      await sendPayload(payload);
    } catch {
      showToast('Failed to send message');
    }
  };

  const handleComposerChange = (val) => {
    setComposer(val);
    if (!activeChatId || !socketRef.current) return;
    socketRef.current.emit('typing', { chatId: activeChatId, isTyping: val.length > 0 });
    clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      socketRef.current?.emit('typing', { chatId: activeChatId, isTyping: false });
    }, 1500);
  };

  const handleReact = async (msgId, emoji) => {
    try {
      await api(`/messages/${msgId}/react`, {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      });
    } catch {
      // ignore
    }
  };

  // ---- Photo picking (chat / story / avatar) ----
  const handlePhotoPick = async (e) => {
    const files = [...(e.target.files || [])].slice(0, 5);
    e.target.value = '';
    if (!files.length) return;
    setEmojiOpen(false);
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      try {
        const url = await downscaleImageFile(f, 1280);
        setPendingMedia((prev) => [...prev, url].slice(0, 5));
      } catch {
        showToast('Photo load nahi hui');
      }
    }
  };

  const handleStoryPick = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const url = await downscaleImageFile(f, 900);
      setStoryForm((prev) => ({ ...prev, media_url: url }));
    } catch {
      showToast('Photo load nahi hui');
    }
  };

  const handleAvatarPick = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const url = await downscaleImageFile(f, 512);
      const res = await api('/users/me', { method: 'PATCH', body: JSON.stringify({ avatar: url }) });
      setUser(res.user);
      showToast('Profile photo updated');
    } catch {
      showToast('Photo update nahi hui');
    }
  };

  // ---- Voice recording ----
  const startRecording = async () => {
    if (isRecording || !activeChatId) return;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        showToast('Is device/browser me recording supported nahi hai');
        return;
      }
      recChatRef.current = { id: activeChatId, members: activeChat?.members || [] };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recChunksRef.current = [];
      recSecondsRef.current = 0;
      setRecSeconds(0);
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) =>
        window.MediaRecorder.isTypeSupported?.(m)
      );
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      rec.ondataavailable = (ev) => {
        if (ev.data?.size) recChunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        clearInterval(recTimerRef.current);
        const shouldSend = recSendRef.current;
        recSendRef.current = false;
        setIsRecording(false);
        if (!shouldSend) return;
        try {
          const blob = new Blob(recChunksRef.current, { type: rec.mimeType || 'audio/webm' });
          const dataUrl = await blobToDataURL(blob);
          const target = recChatRef.current;
          if (target?.id) {
            await sendPayload({
              chatId: target.id,
              members: target.members,
              kind: 'voice',
              text: '',
              media: [dataUrl],
              duration: recSecondsRef.current,
            });
          }
        } catch {
          showToast('Voice message bhej nahi paya');
        }
      };
      mediaRecorderRef.current = rec;
      recSendRef.current = false;
      rec.start();
      setIsRecording(true);
      recTimerRef.current = setInterval(() => {
        recSecondsRef.current += 1;
        setRecSeconds(recSecondsRef.current);
      }, 1000);
    } catch {
      showToast('Mic permission nahi mila — device settings check karo');
    }
  };

  const stopRecording = (send) => {
    recSendRef.current = send;
    try { mediaRecorderRef.current?.stop(); } catch { /* ignore */ }
  };

  // ---- Edit / delete / forward ----
  const handleSaveEdit = async (msg) => {
    const newText = editText.trim();
    if (!newText) return;
    try {
      const payload = { kind: 'text', text: newText, media: [], duration: 0, quote: msg._quote || null, forwarded: Boolean(msg._forwarded || msg.forwarded) };
      const blob = activeChat ? await encryptForMembers(activeChat.members, payload) : null;
      const res = await api(`/messages/${msg.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ text: blob || newText }),
      });
      setEditingId(null);
      const dec = await decryptMessage(res.message);
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...dec } : m)));
      showToast('Message edited');
    } catch {
      showToast('Edit nahi ho paya');
    }
  };

  const handleDelete = async (msg) => {
    if (deleteConfirmId !== msg.id) {
      setDeleteConfirmId(msg.id);
      setTimeout(() => setDeleteConfirmId((cur) => (cur === msg.id ? null : cur)), 3000);
      return;
    }
    try {
      await api(`/messages/${msg.id}`, { method: 'DELETE' });
      setDeleteConfirmId(null);
      setActiveMsgId(null);
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, deleted: true, text: '', media_urls: [], reactions: [], _quote: null } : m))
      );
      refreshAll();
    } catch {
      showToast('Delete nahi ho paya');
    }
  };

  const handleForwardTo = async (targetChat) => {
    if (!forwardMsg) return;
    if (forwardMsg._undecryptable) {
      showToast('Ye encrypted message is device par khul nahi raha, forward nahi hoga');
      return;
    }
    try {
      await sendPayload({
        chatId: targetChat.id,
        members: targetChat.members,
        kind: forwardMsg.type || 'text',
        text: forwardMsg.text || '',
        media: forwardMsg.media_urls || [],
        duration: forwardMsg.duration || 0,
        forwarded: true,
      });
      setForwardMsg(null);
      setActiveMsgId(null);
      showToast(`Forwarded to ${targetChat.title}`);
      refreshAll();
    } catch {
      showToast('Forward nahi ho paya');
    }
  };

  const handleToggleMute = async () => {
    setHeaderMenuOpen(false);
    try {
      await api(`/chats/${activeChat.id}/mute`, { method: 'POST' });
      refreshAll();
    } catch {
      showToast('Mute update nahi hua');
    }
  };

  const handleToggleFavorite = async () => {
    setHeaderMenuOpen(false);
    try {
      await api(`/chats/${activeChat.id}/favorite`, { method: 'POST' });
      refreshAll();
    } catch {
      showToast('Favorite update nahi hua');
    }
  };

  const handlePinChat = async (chatId, e) => {
    e.stopPropagation();
    try {
      await api(`/chats/${chatId}/pin`, { method: 'POST' });
      refreshAll();
    } catch {
      // ignore
    }
  };

  const handleStartChat = async (peerId) => {
    try {
      const res = await api('/chats', {
        method: 'POST',
        body: JSON.stringify({ peerId }),
      });
      setShowNewChat(false);
      await refreshAll();
      if (res.chat?.id) openChat(res.chat.id);
    } catch {
      showToast('Could not start chat');
    }
  };

  const handleCreateGroup = async () => {
    if (!groupName.trim()) return;
    try {
      const res = await api('/chats', {
        method: 'POST',
        body: JSON.stringify({ isGroup: true, name: groupName.trim(), memberIds: users.slice(0, 3).map((u) => u.id) }),
      });
      setGroupName('');
      setShowNewChat(false);
      await refreshAll();
      if (res.chat?.id) openChat(res.chat.id);
    } catch {
      showToast('Could not create group');
    }
  };

  const handlePlaceCall = async (peerId, type = 'voice') => {
    try {
      await api('/calls', {
        method: 'POST',
        body: JSON.stringify({ peer_id: peerId, type }),
      });
      showToast(`Started ${type} call`);
      refreshAll();
    } catch {
      showToast('Call failed');
    }
  };

  const handleAddStory = async (e) => {
    e.preventDefault();
    const media_url =
      storyForm.media_url.trim() ||
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=600&h=900&fit=crop';
    try {
      await api('/stories', {
        method: 'POST',
        body: JSON.stringify({ media_url, caption: storyForm.caption }),
      });
      setStoryForm({ media_url: '', caption: '' });
      setShowNewStory(false);
      showToast('Update posted');
      refreshAll();
    } catch {
      showToast('Could not post update');
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/users/me', {
        method: 'PATCH',
        body: JSON.stringify(profileForm),
      });
      setUser(res.user);
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 1800);
    } catch {
      showToast('Failed to update profile');
    }
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    try {
      const endpoint = authMode === 'login' ? '/auth/login' : '/auth/register';
      const res = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(authForm),
      });
      setToken(res.token);
      setUser(res.user);
      bootstrapIdentity(res.user.id);
      setProfileForm({
        name: res.user.name || '',
        bio: res.user.bio || '',
        phone: res.user.phone || '',
        status: res.user.status || 'online',
      });
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleDemoLogin = async () => {
    setAuthError('');
    try {
      const res = await api('/auth/demo', { method: 'POST' });
      setToken(res.token);
      setUser(res.user);
      setProfileForm({
        name: res.user.name || '',
        bio: res.user.bio || '',
        phone: res.user.phone || '',
        status: res.user.status || 'online',
      });
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setActiveChatId(null);
    setMessages([]);
    socketRef.current?.disconnect();
  };

  const filteredChats = useMemo(() => {
    return chats.filter((c) => {
      const matchesFilter =
        activeFilter === 'all' ||
        (activeFilter === 'favorites' && (c.is_favorite || c.category === 'favorites')) ||
        (activeFilter === 'groups' && c.is_group) ||
        c.category === activeFilter;
      const q = searchQuery.trim().toLowerCase();
      const previewPlain = decryptedPreviews[c.id]?.text || c.last_message?.text || '';
      const matchesQuery =
        !q ||
        c.title.toLowerCase().includes(q) ||
        previewPlain.toLowerCase().includes(q);
      return matchesFilter && matchesQuery;
    });
  }, [chats, activeFilter, searchQuery, decryptedPreviews]);

  const visibleMessages = useMemo(() => {
    const q = chatQuery.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) =>
        (m.text || '').toLowerCase().includes(q) ||
        (m.sender_name || '').toLowerCase().includes(q)
    );
  }, [messages, chatQuery]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    localStorage.setItem('mpc_sound', next ? '1' : '0');
    if (next) setTimeout(playPop, 30);
  };

  const handleNotifToggle = async () => {
    if (notifOn) {
      setNotifOn(false);
      localStorage.setItem('mpc_notif', '0');
      return;
    }
    if (!('Notification' in window)) {
      showToast('Is browser me notifications supported nahi hain');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setNotifOn(true);
        localStorage.setItem('mpc_notif', '1');
        showToast('Notifications ON 🔔');
        new Notification('MaxPopChat', { body: 'Notifications enabled!' });
      } else {
        showToast('Notification permission nahi mili');
      }
    } catch {
      showToast('Notification enable nahi hui');
    }
  };

  const totalUnread = chats.reduce((acc, c) => acc + (c.unread_count || 0), 0);

  // Loading state
  if (authLoading) {
    return (
      <div className="app-stage">
        <div className="phone-frame">
          <div className="screen-bg" style={{ alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ color: 'var(--text-mauve)', fontSize: 14 }}>Loading MaxPopChat…</span>
          </div>
        </div>
      </div>
    );
  }

  // Auth Screen
  if (!user) {
    return (
      <div className="app-stage">
        <div className="phone-frame">
          <div className="screen-bg">
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 26px 40px' }}>
              <div style={{ marginBottom: 28 }}>
                <div
                  style={{
                    width: 54,
                    height: 54,
                    borderRadius: 18,
                    background: 'linear-gradient(135deg, #b94b1f 0%, #4e362d 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginBottom: 16,
                    boxShadow: '0 12px 28px rgba(185, 75, 31, 0.35)',
                  }}
                >
                  <MessageCircle size={28} color="#fff" />
                </div>
                <h1 style={{ fontSize: 30, fontWeight: 700, letterSpacing: '-0.03em', marginBottom: 6 }}>
                  MaxPopChat
                </h1>
                <p style={{ fontSize: 13.5, color: 'var(--text-mauve)', lineHeight: 1.45 }}>
                  Clearer conversations, warmer design, real-time messaging.
                </p>
              </div>

              <div className="glass-card" style={{ padding: 18 }}>
                <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                  <button
                    className={`chip ${authMode === 'login' ? 'active' : ''}`}
                    style={{ flex: 1, justifyContent: 'center', textAlign: 'center' }}
                    onClick={() => setAuthMode('login')}
                  >
                    Sign In
                  </button>
                  <button
                    className={`chip ${authMode === 'register' ? 'active' : ''}`}
                    style={{ flex: 1, justifyContent: 'center', textAlign: 'center' }}
                    onClick={() => setAuthMode('register')}
                  >
                    Create Account
                  </button>
                </div>

                <form onSubmit={handleAuthSubmit}>
                  {authMode === 'register' && (
                    <input
                      className="field-input"
                      placeholder="Full name"
                      value={authForm.name}
                      onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                      required
                    />
                  )}
                  <input
                    className="field-input"
                    placeholder="Username (e.g. you)"
                    value={authForm.username}
                    onChange={(e) => setAuthForm({ ...authForm, username: e.target.value })}
                    required
                  />
                  <input
                    className="field-input"
                    type="password"
                    placeholder="Password"
                    value={authForm.password}
                    onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                    required
                  />
                  {authError && (
                    <p style={{ color: '#ff8a80', fontSize: 12, marginBottom: 10 }}>{authError}</p>
                  )}
                  <button type="submit" className="primary-btn" style={{ marginBottom: 10 }}>
                    {authMode === 'login' ? 'Sign In' : 'Create Account'}
                  </button>
                </form>

                <button className="secondary-btn" onClick={handleDemoLogin}>
                  Continue as Demo User
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-stage">
      <div className="phone-frame">
        {/* Conversation View */}
        {activeChat ? (
          <div className="screen-bg chat-theme">
            <div className="chat-header">
              <button
                className="back-btn"
                onClick={() => {
                  if (isRecording) stopRecording(false);
                  setActiveChatId(null);
                  setChatQuery('');
                  setChatSearchOpen(false);
                  setHeaderMenuOpen(false);
                  setReplyTo(null);
                  setPendingMedia([]);
                }}
                aria-label="Back"
              >
                <ChevronLeft size={22} />
              </button>
              <img src={activeChat.avatar} alt={activeChat.title} className="avatar-img" style={{ width: 38, height: 38 }} />
              <div className="chat-header-meta">
                <div className="chat-header-title">{activeChat.title}</div>
                <div className="chat-header-sub">
                  {activeChat.is_group
                    ? activeChat.members.map((m) => m.name.split(' ')[0]).join(', ')
                    : activeChat.online
                      ? 'Online now'
                      : 'Last seen recently'}
                </div>
              </div>
              <div className="icon-actions" style={{ gap: 4 }}>
                <button
                  className="back-btn"
                  onClick={() => {
                    const peer = activeChat.members.find((m) => m.id !== user.id);
                    if (peer) handlePlaceCall(peer.id, 'video');
                  }}
                >
                  <Video size={18} />
                </button>
                <button
                  className="back-btn"
                  onClick={() => {
                    const peer = activeChat.members.find((m) => m.id !== user.id);
                    if (peer) handlePlaceCall(peer.id, 'voice');
                  }}
                >
                  <Phone size={17} />
                </button>
                <button className="back-btn" onClick={(e) => handlePinChat(activeChat.id, e)} title="Pin chat">
                  <Pin size={16} color={activeChat.pinned ? '#e87a4a' : undefined} />
                </button>
              </div>
            </div>

            <div className="messages-scroll no-scrollbar">
              {visibleMessages.map((msg, idx) => {
                const isMine = msg.sender_id === user.id;
                const prev = visibleMessages[idx - 1];
                const showTime = !prev || msg.created_at - prev.created_at > 180000;
                const showSender = !isMine && (!prev || prev.sender_id !== msg.sender_id);
                const media = msg.type === 'voice' ? [] : msg.media_urls || [];
                const quote =
                  msg._quote ||
                  (msg.reply_to_text ? { sender: msg.reply_to_sender, text: msg.reply_to_text } : null);
                const isForwarded = Boolean(msg._forwarded || msg.forwarded);
                const isEditing = editingId === msg.id;
                const showActions = activeMsgId === msg.id && !msg.deleted;

                return (
                  <React.Fragment key={msg.id}>
                    {showTime && (
                      <div className={`msg-time-label ${isMine ? 'right' : ''}`}>
                        {formatClock(msg.created_at)}
                      </div>
                    )}
                    <div className={`msg-row ${isMine ? 'mine' : ''}`}>
                      {!isMine &&
                        (showSender ? (
                          <img src={msg.sender_avatar} alt="" className="msg-avatar" />
                        ) : (
                          <div className="msg-avatar-spacer" />
                        ))}
                      <div
                        style={{ maxWidth: '78%' }}
                        onClick={() => setActiveMsgId((cur) => (cur === msg.id ? null : msg.id))}
                      >
                        {isForwarded && !msg.deleted && (
                          <div className="forwarded-label">Forwarded</div>
                        )}
                        {msg.deleted ? (
                          <div
                            className={`bubble ${isMine ? 'mine' : 'theirs'} deleted-bubble`}
                            style={{ maxWidth: '100%' }}
                          >
                            🚫 This message was deleted
                          </div>
                        ) : isEditing ? (
                          <div className="edit-row" onClick={(e) => e.stopPropagation()}>
                            <input
                              className="edit-input"
                              value={editText}
                              onChange={(e) => setEditText(e.target.value)}
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSaveEdit(msg);
                                if (e.key === 'Escape') setEditingId(null);
                              }}
                            />
                            <button type="button" className="edit-btn" onClick={() => handleSaveEdit(msg)}>
                              Save
                            </button>
                            <button type="button" className="edit-btn ghost" onClick={() => setEditingId(null)}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            {msg.type === 'voice' ? (
                              <VoiceBubble msg={msg} isMine={isMine} />
                            ) : media.length === 1 ? (
                              <img
                                src={media[0]}
                                alt="Shared photo"
                                className="media-single"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPreviewImage(media[0]);
                                }}
                              />
                            ) : media.length > 1 ? (
                              <div className="media-stack-wrap">
                                {media.slice(0, 3).map((url, i) => (
                                  <div key={i} className="media-stack-card">
                                    <img
                                      src={url}
                                      alt="Shared media"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setPreviewImage(url);
                                      }}
                                    />
                                    {i === 1 && media.length > 3 && (
                                      <span className="media-more-pill">+{media.length - 3} photos</span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                            {(msg.text || quote) && (
                              <div
                                className={`bubble ${isMine ? 'mine' : 'theirs'}`}
                                style={{ maxWidth: '100%' }}
                                onDoubleClick={() => handleReact(msg.id, '❤️')}
                              >
                                {showSender && activeChat.is_group && (
                                  <div className="bubble-sender">{msg.sender_name}</div>
                                )}
                                {quote && (
                                  <div className="quote-strip">
                                    <div className="quote-sender">{quote.sender}</div>
                                    <div className="quote-text">{quote.text}</div>
                                  </div>
                                )}
                                {msg.text && (
                                  <div>
                                    {renderMessageText(msg.text, chatQuery.trim())}
                                    {msg.edited_at && <span className="edited-label">edited</span>}
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        )}
                        {!msg.deleted && msg.reactions?.length > 0 && (
                          <div className="reactions-row" style={{ justifyContent: isMine ? 'flex-end' : 'flex-start' }}>
                            {msg.reactions.map((r) => (
                              <button
                                key={r.emoji}
                                className="reaction-pill"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleReact(msg.id, r.emoji);
                                }}
                              >
                                <span>{r.emoji}</span>
                                <span>{r.count}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {showActions && (
                          <div className={`msg-actions ${isMine ? 'mine' : ''}`} onClick={(e) => e.stopPropagation()}>
                            <button type="button" className="msg-action-btn" onClick={() => handleReact(msg.id, '❤️')}>
                              ❤️
                            </button>
                            <button
                              type="button"
                              className="msg-action-btn"
                              onClick={() => {
                                setReplyTo(msg);
                                setActiveMsgId(null);
                                setTimeout(() => composerInputRef.current?.focus(), 50);
                              }}
                            >
                              <Reply size={12} /> Reply
                            </button>
                            <button
                              type="button"
                              className="msg-action-btn"
                              onClick={() => {
                                setForwardMsg(msg);
                                setActiveMsgId(null);
                              }}
                            >
                              <Forward size={12} /> Forward
                            </button>
                            {isMine && msg.type === 'text' && !msg._undecryptable && (
                              <button
                                type="button"
                                className="msg-action-btn"
                                onClick={() => {
                                  setEditingId(msg.id);
                                  setEditText(msg.text || '');
                                  setActiveMsgId(null);
                                }}
                              >
                                <Pencil size={12} /> Edit
                              </button>
                            )}
                            {isMine && (
                              <button
                                type="button"
                                className={`msg-action-btn danger ${deleteConfirmId === msg.id ? 'confirm' : ''}`}
                                onClick={() => handleDelete(msg)}
                              >
                                <Trash2 size={12} /> {deleteConfirmId === msg.id ? 'Tap again to delete' : 'Delete'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </React.Fragment>
                );
              })}

              {typingUser && (
                <div className="msg-row">
                  <div className="bubble theirs" style={{ fontSize: 12, color: 'var(--text-mauve)' }}>
                    typing…
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            <div className="composer-area">
              {replyTo && (
                <div className="reply-bar">
                  <Reply size={14} color="#e87a4a" style={{ flexShrink: 0 }} />
                  <div className="reply-bar-text">
                    <span>{replyTo.sender_name || 'Message'}</span>
                    <small>{snippetOf(replyTo) || 'Message'}</small>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setReplyTo(null)}
                    aria-label="Cancel reply"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {pendingMedia.length > 0 && (
                <div className="pending-tray no-scrollbar">
                  {pendingMedia.map((url, i) => (
                    <div key={i} className="pending-item">
                      <img src={url} alt="Selected" />
                      <button
                        type="button"
                        className="pending-remove"
                        onClick={() => setPendingMedia((prev) => prev.filter((_, j) => j !== i))}
                        aria-label="Remove photo"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {isRecording ? (
                <div className="rec-bar">
                  <span className="rec-dot" />
                  <span style={{ fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>{formatDuration(recSeconds)}</span>
                  <span className="rec-bars">
                    {[10, 16, 8, 18, 12, 20, 9, 15, 11, 17, 8, 14].map((h, i) => (
                      <span key={i} style={{ height: h }} />
                    ))}
                  </span>
                  <button type="button" className="rec-cancel" onClick={() => stopRecording(false)} aria-label="Cancel recording">
                    <Trash2 size={17} />
                  </button>
                  <button type="button" className="composer-send primary" style={{ width: 38, height: 38 }} onClick={() => stopRecording(true)} aria-label="Send voice message">
                    <Send size={16} />
                  </button>
                </div>
              ) : (
                <>
                  {emojiOpen && (
                    <div className="emoji-grid">
                      {EMOJI_PICKER.map((e) => (
                        <button
                          key={e}
                          type="button"
                          onClick={() => handleComposerChange(composer + e)}
                        >
                          {e}
                        </button>
                      ))}
                    </div>
                  )}
                  <form className="composer-wrap" onSubmit={handleSend}>
                    <div className="composer-pill">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setEmojiOpen((o) => !o)}
                        aria-label="Emoji picker"
                      >
                        <Smile size={19} color="var(--text-mauve)" />
                      </button>
                      <input
                        ref={composerInputRef}
                        className="composer-input"
                        placeholder="Message…"
                        value={composer}
                        onChange={(e) => handleComposerChange(e.target.value)}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => fileInputRef.current?.click()}
                        aria-label="Send photo"
                      >
                        <Camera size={18} color="var(--text-mauve)" />
                      </button>
                    </div>
                    {composer.trim() || pendingMedia.length > 0 ? (
                      <button type="submit" className="composer-send primary" aria-label="Send">
                        <Send size={18} />
                      </button>
                    ) : (
                      <button type="button" className="composer-send" onClick={startRecording} aria-label="Record voice message">
                        <Mic size={18} />
                      </button>
                    )}
                  </form>
                </>
              )}
            </div>
          </div>
        ) : (
          /* Main Tabbed Views */
          <div className="screen-bg">

            {/* CHATS TAB */}
            {tab === 'chats' && (
              <>
                <div className="top-header">
                  <h1>Chats</h1>
                  <div className="icon-actions">
                    <button
                      className="circle-btn"
                      onClick={() => setShowSearch((s) => !s)}
                      aria-label="Search"
                    >
                      <Search size={17} />
                    </button>
                    <button
                      className="circle-btn"
                      onClick={() => setShowNewStory(true)}
                      aria-label="Post update"
                    >
                      <Camera size={17} />
                    </button>
                    <button
                      className="circle-btn"
                      onClick={() => setTab('profile')}
                      aria-label="Settings"
                    >
                      <MoreVertical size={17} />
                    </button>
                  </div>
                </div>

                {showSearch && (
                  <div className="search-bar-wrap">
                    <input
                      className="search-input"
                      placeholder="Search conversations…"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      autoFocus
                    />
                  </div>
                )}

                {/* Stories row */}
                <div className="stories-row no-scrollbar">
                  <button className="story-item" onClick={() => setShowNewStory(true)}>
                    <div className="story-card add-story">
                      <Plus size={20} />
                    </div>
                    <span className="story-name">You</span>
                  </button>
                  <div className="story-divider" />
                  {stories.map((st) => (
                    <button
                      key={st.id}
                      className="story-item"
                      onClick={async () => {
                        setActiveStory(st);
                        await api(`/stories/${st.id}/seen`, { method: 'POST' });
                        setStories((prev) =>
                          prev.map((x) => (x.id === st.id ? { ...x, seen: 1 } : x))
                        );
                      }}
                    >
                      <div className={`story-card ${st.seen ? 'seen' : ''}`}>
                        <img src={st.media_url} alt={st.user_name} />
                        <span className="story-count">{st.count || 1}</span>
                      </div>
                      <span className="story-name">{st.user_name.split(' ')[0]}</span>
                    </button>
                  ))}
                </div>

                {/* Filter chips */}
                <div className="filter-chips no-scrollbar">
                  {FILTERS.map((f) => (
                    <button
                      key={f.id}
                      className={`chip ${activeFilter === f.id ? 'active' : ''}`}
                      onClick={() => setActiveFilter(f.id)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {/* Chat list */}
                <div className="chat-list no-scrollbar">
                  {filteredChats.map((chat) => {
                    const last = chat.last_message;
                    const isMine = last?.sender_id === user.id;
                    const decLast = chat.id in decryptedPreviews ? decryptedPreviews[chat.id] : null;
                    let previewText = 'Start a conversation';
                    if (last?.deleted) {
                      previewText = 'This message was deleted';
                    } else if (decLast) {
                      previewText = decLast._undecryptable
                        ? '🔒 Encrypted message'
                        : decLast.type === 'voice'
                          ? '🎤 Voice message'
                          : decLast.media_urls?.length
                            ? decLast.text || 'Photo'
                            : decLast.text || 'Message';
                    } else if (last) {
                      previewText = isE2eeText(last.text)
                        ? '🔒 Encrypted message'
                        : last.type === 'voice'
                          ? '🎤 Voice message'
                          : last.media_urls?.length
                            ? 'Photo album'
                            : last.text;
                    }
                    const previewIsVoice = (decLast?.type || last?.type) === 'voice' && !last?.deleted;
                    return (
                      <button key={chat.id} className="chat-row" onClick={() => openChat(chat.id)}>
                        <div className="avatar-wrap">
                          <img src={chat.avatar} alt={chat.title} className="avatar-img" />
                          {chat.online && !chat.is_group && <span className="online-dot" />}
                        </div>
                        <div className="chat-info">
                          <div className="chat-top">
                            <span className="chat-title">{chat.title}</span>
                            <span className={`chat-time ${chat.unread_count > 0 ? 'unread' : ''}`}>
                              {formatRelativeTime(chat.updated_at)}
                            </span>
                          </div>
                          <div className="chat-bottom">
                            <span className="chat-preview">
                              {isMine && <CheckCheck size={14} color="#63b3ed" />}
                              {last?.media_urls?.length > 0 && <ImageIcon size={13} />}
                              {chat.is_group && last && !isMine && (
                                <span style={{ color: 'var(--text-mauve)' }}>
                                  {last.sender_name?.split(' ')[0]} :
                                </span>
                              )}
                              <span>{previewText}</span>
                            </span>
                            <span className="chat-badges">
                              {chat.pinned && <Pin size={13} color="var(--text-muted)" />}
                              {chat.unread_count > 0 && (
                                <span className="unread-badge">{chat.unread_count}</span>
                              )}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                  {filteredChats.length === 0 && (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 13, marginTop: 40, padding: '0 24px', lineHeight: 1.6 }}>
                      {chats.length === 0
                        ? 'No chats yet. Tap + below to start your first conversation.'
                        : 'No conversations match this filter.'}
                    </p>
                  )}
                </div>
              </>
            )}

            {/* CALLS TAB */}
            {tab === 'calls' && (
              <>
                <div className="top-header">
                  <h1>Calls</h1>
                  <button className="circle-btn" onClick={() => setShowNewChat(true)}>
                    <Phone size={17} />
                  </button>
                </div>
                <div className="section-scroll no-scrollbar">
                  {calls.length === 0 && (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 13, marginTop: 24 }}>
                      No calls yet.
                    </p>
                  )}
                  {calls.map((c) => (
                    <div key={c.id} className="chat-row" style={{ padding: '10px 4px' }}>
                      <img src={c.peer_avatar} alt={c.peer_name} className="avatar-img" />
                      <div className="chat-info">
                        <div className="chat-title" style={{ color: c.missed ? '#ff8a80' : '#fff' }}>
                          {c.peer_name}
                        </div>
                        <div className="chat-preview" style={{ marginTop: 3 }}>
                          {c.missed ? (
                            <PhoneMissed size={13} color="#ff8a80" />
                          ) : c.direction === 'incoming' ? (
                            <PhoneIncoming size={13} color="#81c784" />
                          ) : (
                            <PhoneOutgoing size={13} color="var(--text-mauve)" />
                          )}
                          <span>
                            {c.missed ? 'Missed' : c.duration} · {formatRelativeTime(c.created_at)}
                          </span>
                        </div>
                      </div>
                      <button
                        className="circle-btn"
                        onClick={() => handlePlaceCall(c.peer_id, c.type)}
                      >
                        {c.type === 'video' ? <Video size={16} /> : <Phone size={16} />}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* UPDATES TAB */}
            {tab === 'updates' && (
              <>
                <div className="top-header">
                  <h1>Updates</h1>
                  <button className="circle-btn" onClick={() => setShowNewStory(true)}>
                    <Plus size={18} />
                  </button>
                </div>
                <div className="section-scroll no-scrollbar">
                  {stories.length === 0 && (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 13, marginTop: 24 }}>
                      No updates yet. Tap + to post the first one.
                    </p>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    {stories.map((st) => (
                      <div
                        key={st.id}
                        onClick={() => setActiveStory(st)}
                        style={{
                          position: 'relative',
                          height: 200,
                          borderRadius: 20,
                          overflow: 'hidden',
                          cursor: 'pointer',
                          border: '1px solid rgba(255,255,255,0.1)',
                        }}
                      >
                        <img
                          src={st.media_url}
                          alt={st.user_name}
                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                        <div
                          style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'linear-gradient(180deg, transparent 40%, rgba(12,7,6,0.85) 100%)',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'flex-end',
                            padding: 12,
                          }}
                        >
                          <div style={{ fontSize: 13, fontWeight: 600 }}>{st.user_name}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-mauve)' }}>{st.caption}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* PROFILE & SETTINGS TAB */}
            {tab === 'profile' && (
              <>
                <div className="top-header">
                  <h1>Profile</h1>
                  <button className="circle-btn" onClick={handleLogout} title="Sign out">
                    <LogOut size={16} />
                  </button>
                </div>
                <div className="section-scroll no-scrollbar">
                  <div className="glass-card" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <img
                      src={user.avatar}
                      alt={user.name}
                      style={{ width: 62, height: 62, borderRadius: 999, objectFit: 'cover' }}
                    />
                    <div>
                      <div style={{ fontSize: 18, fontWeight: 600 }}>{user.name}</div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-mauve)' }}>@{user.username}</div>
                      <div style={{ fontSize: 12, color: '#e87a4a', marginTop: 2 }}>
                        ● {profileForm.status}
                      </div>
                    </div>
                  </div>

                  <form className="glass-card" onSubmit={handleSaveProfile}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                      <Settings size={16} color="var(--text-mauve)" />
                      <span style={{ fontSize: 14, fontWeight: 600 }}>Account Settings</span>
                    </div>
                    <input
                      className="field-input"
                      placeholder="Display name"
                      value={profileForm.name}
                      onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                    />
                    <input
                      className="field-input"
                      placeholder="Bio"
                      value={profileForm.bio}
                      onChange={(e) => setProfileForm({ ...profileForm, bio: e.target.value })}
                    />
                    <input
                      className="field-input"
                      placeholder="Phone"
                      value={profileForm.phone}
                      onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                    />
                    <select
                      className="field-input"
                      value={profileForm.status}
                      onChange={(e) => setProfileForm({ ...profileForm, status: e.target.value })}
                    >
                      <option value="online">Online</option>
                      <option value="away">Away</option>
                      <option value="offline">Offline</option>
                    </select>
                    <button type="submit" className="primary-btn">
                      {profileSaved ? 'Saved ✓' : 'Save Changes'}
                    </button>
                  </form>

                  <button className="secondary-btn" onClick={handleLogout}>
                    Sign Out
                  </button>
                </div>
              </>
            )}

            {/* Floating Bottom Navigation */}
            <div className="bottom-nav-wrap">
              <div className="bottom-nav-pill">
                <button
                  className={`nav-btn ${tab === 'chats' ? 'active' : ''}`}
                  onClick={() => setTab('chats')}
                >
                  <MessageCircle size={20} fill={tab === 'chats' ? '#fff' : 'none'} />
                  {totalUnread > 0 && <span className="nav-dot" />}
                  <span>Chats</span>
                </button>
                <button
                  className={`nav-btn ${tab === 'calls' ? 'active' : ''}`}
                  onClick={() => setTab('calls')}
                >
                  <Phone size={19} />
                  <span>Call</span>
                </button>
                <button
                  className={`nav-btn ${tab === 'updates' ? 'active' : ''}`}
                  onClick={() => setTab('updates')}
                >
                  <CircleDashed size={20} />
                  <span>Updates</span>
                </button>
                <button
                  className={`nav-btn ${tab === 'profile' ? 'active' : ''}`}
                  onClick={() => setTab('profile')}
                >
                  <User size={20} />
                  <span>Profile</span>
                </button>
              </div>
              <button className="fab-btn" onClick={() => setShowNewChat(true)} aria-label="New chat">
                <Plus size={24} />
              </button>
            </div>
          </div>
        )}

        {/* New Chat / Group Modal */}
        {showNewChat && (
          <div className="modal-overlay" onClick={() => setShowNewChat(false)}>
            <div className="modal-sheet no-scrollbar" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h3 style={{ fontSize: 17, fontWeight: 600 }}>New Chat</h3>
                <button className="circle-btn" style={{ width: 30, height: 30 }} onClick={() => setShowNewChat(false)}>
                  <X size={15} />
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                <input
                  className="field-input"
                  style={{ marginBottom: 0, flex: 1 }}
                  placeholder="Create group name…"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                />
                <button
                  className="primary-btn"
                  style={{ width: 'auto', padding: '0 16px' }}
                  onClick={handleCreateGroup}
                >
                  Create
                </button>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>Contacts</div>
              {users.length === 0 && (
                <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.6 }}>
                  No contacts yet. Ask a friend to install MaxPopChat and create an
                  account — they'll appear here and you can chat instantly.
                </p>
              )}
              {users.map((u) => (
                <button key={u.id} className="chat-row" onClick={() => handleStartChat(u.id)}>
                  <img src={u.avatar} alt={u.name} className="avatar-img" style={{ width: 40, height: 40 }} />
                  <div className="chat-info">
                    <div className="chat-title">{u.name}</div>
                    <div className="chat-preview">@{u.username}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Post Update Modal */}
        {showNewStory && (
          <div className="modal-overlay" onClick={() => setShowNewStory(false)}>
            <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h3 style={{ fontSize: 17, fontWeight: 600 }}>Post Update</h3>
                <button className="circle-btn" style={{ width: 30, height: 30 }} onClick={() => setShowNewStory(false)}>
                  <X size={15} />
                </button>
              </div>
              <form onSubmit={handleAddStory}>
                {storyForm.media_url.startsWith('data:') && (
                  <img src={storyForm.media_url} alt="Selected" className="story-pick-thumb" />
                )}
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ marginBottom: 10 }}
                  onClick={() => storyFileRef.current?.click()}
                >
                  <Camera size={15} style={{ verticalAlign: '-3px', marginRight: 6 }} />
                  Phone se photo lo
                </button>
                <input
                  className="field-input"
                  placeholder="Image URL (optional — uses preset sunset)"
                  value={storyForm.media_url.startsWith('data:') ? '' : storyForm.media_url}
                  onChange={(e) => setStoryForm({ ...storyForm, media_url: e.target.value })}
                />
                <input
                  className="field-input"
                  placeholder="Write a caption…"
                  value={storyForm.caption}
                  onChange={(e) => setStoryForm({ ...storyForm, caption: e.target.value })}
                />
                <button type="submit" className="primary-btn">
                  Share Update
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Story Viewer */}
        {activeStory && (
          <div className="story-viewer" onClick={() => setActiveStory(null)}>
            <img src={activeStory.media_url} alt="" className="bg" />
            <div
              style={{
                position: 'relative',
                zIndex: 2,
                padding: '54px 18px 20px',
                background: 'linear-gradient(180deg, rgba(0,0,0,0.65) 0%, transparent 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <img src={activeStory.user_avatar} alt="" className="avatar-img" style={{ width: 36, height: 36 }} />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{activeStory.user_name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-cream)' }}>
                    {formatRelativeTime(activeStory.created_at)}
                  </div>
                </div>
              </div>
              <button className="circle-btn" onClick={() => setActiveStory(null)}>
                <X size={16} />
              </button>
            </div>
            <div
              style={{
                marginTop: 'auto',
                position: 'relative',
                zIndex: 2,
                padding: '30px 20px 44px',
                background: 'linear-gradient(0deg, rgba(0,0,0,0.75) 0%, transparent 100%)',
                fontSize: 15,
              }}
            >
              {activeStory.caption}
            </div>
          </div>
        )}

        {/* Forward Modal */}
        {forwardMsg && (
          <div className="modal-overlay" onClick={() => setForwardMsg(null)}>
            <div className="modal-sheet no-scrollbar" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h3 style={{ fontSize: 17, fontWeight: 600 }}>Forward to</h3>
                <button className="circle-btn" style={{ width: 30, height: 30 }} onClick={() => setForwardMsg(null)}>
                  <X size={15} />
                </button>
              </div>
              <div
                style={{
                  fontSize: 12.5,
                  color: 'var(--text-mauve)',
                  background: 'rgba(255,255,255,0.06)',
                  borderRadius: 12,
                  padding: '9px 12px',
                  marginBottom: 12,
                }}
              >
                {snippetOf(forwardMsg) || 'Message'}
              </div>
              {chats
                .filter((c) => c.id !== forwardMsg.chat_id)
                .map((c) => (
                  <button key={c.id} className="chat-row" onClick={() => handleForwardTo(c)}>
                    <img src={c.avatar} alt={c.title} className="avatar-img" style={{ width: 40, height: 40 }} />
                    <div className="chat-info">
                      <div className="chat-title">{c.title}</div>
                      <div className="chat-preview">{c.is_group ? 'Group' : 'Chat'}</div>
                    </div>
                    <Forward size={16} color="var(--text-mauve)" />
                  </button>
                ))}
              {chats.filter((c) => c.id !== forwardMsg.chat_id).length === 0 && (
                <p style={{ fontSize: 12.5, color: 'var(--text-muted)', textAlign: 'center', padding: 12 }}>
                  Forward karne ke liye koi aur chat nahi hai.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Full-screen photo viewer */}
        {previewImage && (
          <div className="image-viewer" onClick={() => setPreviewImage(null)}>
            <img src={previewImage} alt="Full view" />
            <button
              type="button"
              className="circle-btn image-viewer-close"
              onClick={() => setPreviewImage(null)}
              aria-label="Close photo"
            >
              <X size={17} />
            </button>
          </div>
        )}

        {/* Toast */}
        {toast && (
          <div
            style={{
              position: 'absolute',
              top: 56,
              left: '50%',
              transform: 'translateX(-50%)',
              background: 'rgba(12,7,6,0.9)',
              border: '1px solid var(--glass-border)',
              color: '#fff',
              padding: '7px 14px',
              borderRadius: 999,
              fontSize: 12,
              zIndex: 80,
              whiteSpace: 'nowrap',
            }}
          >
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}
