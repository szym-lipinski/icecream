// Simple in-room chat between the two online players.
// Floating icon (touch / iPad) + Enter key (desktop). Renders above all modals,
// so it keeps working while the end-of-game rematch window is visible.

const MAX_MESSAGES = 60;

function formatClock(ts) {
  const d = new Date(typeof ts === 'number' && ts > 0 ? ts : Date.now());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export class ChatUI {
  constructor({ onSend, onIncoming } = {}) {
    this.onSend = onSend || (async () => false);
    this.onIncoming = onIncoming || (() => {});
    this.available = false;
    this.unread = 0;
    this.seenIds = new Set();
    this.lastSendAt = 0;

    this.el = {
      toggle: document.getElementById('chat-toggle'),
      unread: document.getElementById('chat-unread'),
      panel: document.getElementById('chat-panel'),
      close: document.getElementById('chat-close'),
      list: document.getElementById('chat-messages'),
      form: document.getElementById('chat-form'),
      input: document.getElementById('chat-input'),
      empty: document.getElementById('chat-empty'),
    };

    this.el.toggle?.addEventListener('click', () => this.toggle());
    this.el.close?.addEventListener('click', () => this.close());
    this.el.form?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    this.el.input?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      } else if (e.key === 'Enter' && !this.el.input.value.trim()) {
        e.preventDefault();
        this.close();
      }
    });
  }

  isOpen() {
    return Boolean(this.el.panel && !this.el.panel.classList.contains('hidden'));
  }

  setAvailable(available) {
    const next = Boolean(available);
    if (next === this.available) return;
    this.available = next;
    this.el.toggle?.classList.toggle('hidden', !next);
    if (!next) {
      this.close();
      this.reset();
    }
  }

  open() {
    if (!this.available || !this.el.panel) return;
    this.el.panel.classList.remove('hidden');
    this.el.toggle?.classList.add('is-open');
    this.el.toggle?.setAttribute('aria-expanded', 'true');
    this.setUnread(0);
    this.scrollToBottom();
    // Focus after the panel becomes visible (also brings up the iPad keyboard on tap)
    requestAnimationFrame(() => this.el.input?.focus());
  }

  close() {
    if (!this.el.panel) return;
    this.el.panel.classList.add('hidden');
    this.el.toggle?.classList.remove('is-open');
    this.el.toggle?.setAttribute('aria-expanded', 'false');
    if (document.activeElement === this.el.input) this.el.input.blur();
  }

  toggle() {
    if (this.isOpen()) this.close();
    else this.open();
  }

  reset() {
    this.seenIds.clear();
    if (this.el.list) this.el.list.innerHTML = '';
    this.el.empty?.classList.remove('hidden');
    this.setUnread(0);
  }

  setUnread(n) {
    this.unread = Math.max(0, n);
    if (!this.el.unread) return;
    this.el.unread.textContent = this.unread > 9 ? '9+' : String(this.unread);
    this.el.unread.classList.toggle('hidden', this.unread === 0);
    this.el.toggle?.classList.toggle('has-unread', this.unread > 0);
  }

  scrollToBottom() {
    if (this.el.list) this.el.list.scrollTop = this.el.list.scrollHeight;
  }

  async submit() {
    const input = this.el.input;
    if (!input) return;
    const text = input.value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const now = Date.now();
    if (now - this.lastSendAt < 600) return; // gentle anti-spam throttle
    this.lastSendAt = now;
    input.value = '';
    const ok = await this.onSend(text);
    if (!ok) {
      input.value = text;
    }
    input.focus();
  }

  addMessage({ id, name, text, ts, mine }) {
    if (!this.el.list || !text) return;
    if (id) {
      if (this.seenIds.has(id)) return;
      this.seenIds.add(id);
    }
    this.el.empty?.classList.add('hidden');

    const li = document.createElement('li');
    li.className = `chat-msg ${mine ? 'is-mine' : 'is-theirs'}`;

    const meta = document.createElement('div');
    meta.className = 'chat-meta';
    meta.textContent = `${mine ? 'Ty' : name} · ${formatClock(ts)}`;

    const bubble = document.createElement('div');
    bubble.className = 'chat-bubble';
    bubble.textContent = text; // textContent keeps chat XSS-safe

    li.append(meta, bubble);
    this.el.list.appendChild(li);

    while (this.el.list.children.length > MAX_MESSAGES) {
      this.el.list.firstElementChild.remove();
    }
    this.scrollToBottom();

    if (!mine) {
      if (!this.isOpen()) this.setUnread(this.unread + 1);
      this.onIncoming({ name, text });
    }
  }
}
