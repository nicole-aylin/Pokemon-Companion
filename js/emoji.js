// The chat's emoji picker: a short, hand-picked set of emoji in groups. Emoji are plain text, so a
// message holds them like any other character. It keeps to emoji up to Unicode 12, which Windows
// 10's font has: newer ones show as empty boxes there. Anyone can still type or paste others.

export const EMOJI = [
  ['Smileys', '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😎 🤓 🥳 🤗 🤭 🤫 🤔 😐 😑 😶 🙄 😏 😬 😌 😔 😪 😴 😷 🤒 🤕 🤢 🥵 🥶 😵 🤯 🥴 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 👻 👽 🤖 💩'],
  ['Hands', '👍 👎 👏 🙌 👐 🤝 🙏 ✌️ 🤞 🤟 🤘 👌 👈 👉 👆 👇 ☝️ ✋ 🖐️ 👋 🤙 💪 ✍️ 👀 '],
  ['Hearts', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 💨 💤 💬 💭'],
  ['Battle', '⚔️ 🛡️ 🏹 🎯 🔥 💧 ⚡ 🌿 ❄️ 🥊 ☠️ 🧪 🌍 🌪️ 🔮 🐛 👻 🐉 🌑 ⚙️ 🧚 ⭐ ✨ 🌟 💥 🩹 💊 🏆 🥇 🥈 🥉 🎖️ 🏅'],
  ['Nature', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🐞 🦋 🐌 🐢 🐍 🦎 🐙 🦑 🦀 🐠 🐟 🐬 🐳 🦈 🐊 🦖 🌸 🌻 🌹 🌲 🌴 🌵 🍄 🍁 🌈 ☀️ 🌙 ☁️ 🌧️ ⛈️ 🌨️ 🌊'],
  ['Food', '🍎 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥕 🌽 🌶️ 🥔 🍞 🧀 🥚 🍳 🥞 🍔 🍟 🍕 🌭 🥪 🌮 🍜 🍝 🍣 🍙 🍘 🍡 🍦 🍰 🎂 🍪 🍫 🍬 🍭 🍯 ☕ 🍵 🧃 🍺 🍷'],
  ['Things', '🎒 🧭 🗺️ ⛺ 🏕️ 🏔️ 🏠 🏥 🏪 🚲 🚂 ⛵ 🎲 🎮 🎨 🎤 🎵 🎶 📖 📜 📝 ✉️ 📦 🔑 🗝️ 💰 💎 🔔 📣 ⏰ ⌛ 🎁 🎀 🎉 🎊 🧸 🪀'],
  ['Symbols', '✅ ❌ ❗ ❓ ‼️ ⁉️ ⚠️ 🚫 ➡️ ⬅️ ⬆️ ⬇️ 🔄 ➕ ➖ ✖️ 🆗 🆕 🆒 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪'],
].map(([name, list]) => [name, list.split(' ').filter(Boolean)]);

const RECENT = 'utt:chat-emoji-recent';
const MAX_RECENT = 24;

/** The emoji this browser used last, newest first. */
export function recentEmoji() {
  try { const r = JSON.parse(localStorage.getItem(RECENT) || '[]'); return Array.isArray(r) ? r.filter(e => typeof e === 'string').slice(0, MAX_RECENT) : []; }
  catch { return []; }
}
export function useEmoji(e) {
  localStorage.setItem(RECENT, JSON.stringify([e, ...recentEmoji().filter(x => x !== e)].slice(0, MAX_RECENT)));
}
