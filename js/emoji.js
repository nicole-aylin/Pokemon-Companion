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

// ---------------------------------------------------------------- faces and :codes: as you type
// A face such as :D turns into its emoji when it stands on its own (the start of the message or a
// space before it) and a space or new line is typed after it, or the message is sent with it last.
// A Discord-style :code: turns into its emoji as soon as its closing colon is typed. Nothing turns
// inside `code`, in a /roll, or in pasted text. Faces that read as ordinary text are left out:
// 8) in "(rule 8)", B) in "(Plan B)", D: in "Route D:".
export const FACES = {
  ':)': '🙂', ':-)': '🙂', '(:': '🙂', ':]': '🙂', ':D': '😀', ':-D': '😀', 'xD': '😆', 'XD': '😆',
  ';)': '😉', ';-)': '😉', ':(': '🙁', ':-(': '🙁', ':[': '🙁', ":'(": '😢', ":'-(": '😢', 'T_T': '😭', ';_;': '😭',
  ':P': '😛', ':p': '😛', ':-P': '😛', ':-p': '😛', ';P': '😜', ';p': '😜', ':O': '😮', ':o': '😮', ':-O': '😮', ':-o': '😮',
  ':|': '😐', ':-|': '😐', ':/': '😕', ':-/': '😕', ':\\': '😕', ':S': '😖', ':s': '😖', ':*': '😘', ':-*': '😘',
  '>:(': '😠', '>:-(': '😠', '>:)': '😈', '>:D': '😈', '8-)': '😎', 'B-)': '😎', '^_^': '😊', '^^': '😊',
  'o_O': '😳', 'O_o': '😳', 'o.O': '😳', 'O.o': '😳', '-_-': '😑', ':$': '😳', '<3': '❤️', '</3': '💔', ':3': '😺',
};
export const CODES = Object.fromEntries(`smile 😄 grin 😁 joy 😂 rofl 🤣 laughing 😆 sweat_smile 😅 slight_smile 🙂 smiley 😃
  wink 😉 blush 😊 innocent 😇 heart_eyes 😍 star_struck 🤩 kissing_heart 😘 yum 😋 stuck_out_tongue 😛 zany_face 🤪
  sunglasses 😎 nerd 🤓 partying_face 🥳 hugging 🤗 hugs 🤗 shushing_face 🤫 thinking 🤔 neutral_face 😐 expressionless 😑
  rolling_eyes 🙄 smirk 😏 grimacing 😬 relieved 😌 pensive 😔 sleepy 😪 sleeping 😴 mask 😷 nauseated_face 🤢 hot_face 🥵
  cold_face 🥶 dizzy_face 😵 exploding_head 🤯 confused 😕 worried 😟 frowning 🙁 open_mouth 😮 astonished 😲 flushed 😳
  pleading_face 🥺 fearful 😨 cold_sweat 😰 cry 😢 sob 😭 scream 😱 weary 😩 tired_face 😫 yawning_face 🥱 triumph 😤
  rage 😡 angry 😠 smiling_imp 😈 skull 💀 ghost 👻 alien 👽 robot 🤖 poop 💩
  thumbsup 👍 +1 👍 thumbsdown 👎 -1 👎 clap 👏 raised_hands 🙌 handshake 🤝 pray 🙏 wave 👋 ok_hand 👌 muscle 💪 v ✌️
  crossed_fingers 🤞 metal 🤘 point_right 👉 point_left 👈 point_up 👆 point_down 👇 eyes 👀 writing_hand ✍️
  heart ❤️ orange_heart 🧡 yellow_heart 💛 green_heart 💚 blue_heart 💙 purple_heart 💜 black_heart 🖤 broken_heart 💔
  two_hearts 💕 sparkling_heart 💖 100 💯 anger 💢 boom 💥 dizzy 💫 sweat_drops 💦 dash 💨 zzz 💤 speech_balloon 💬 thought_balloon 💭
  crossed_swords ⚔️ shield 🛡️ bow_and_arrow 🏹 dart 🎯 fire 🔥 droplet 💧 zap ⚡ herb 🌿 snowflake ❄️ boxing_glove 🥊
  skull_crossbones ☠️ test_tube 🧪 earth_africa 🌍 cloud_tornado 🌪️ crystal_ball 🔮 bug 🐛 dragon 🐉 new_moon 🌑 gear ⚙️ fairy 🧚
  star ⭐ sparkles ✨ star2 🌟 adhesive_bandage 🩹 pill 💊 trophy 🏆 first_place 🥇 second_place 🥈 third_place 🥉 medal 🏅
  dog 🐶 cat 🐱 mouse 🐭 hamster 🐹 rabbit 🐰 fox 🦊 bear 🐻 panda_face 🐼 koala 🐨 tiger 🐯 lion_face 🦁 cow 🐮 pig 🐷 frog 🐸
  monkey_face 🐵 chicken 🐔 penguin 🐧 bird 🐦 duck 🦆 eagle 🦅 owl 🦉 bat 🦇 wolf 🐺 boar 🐗 horse 🐴 unicorn 🦄 bee 🐝
  beetle 🐞 butterfly 🦋 snail 🐌 turtle 🐢 snake 🐍 lizard 🦎 octopus 🐙 squid 🦑 crab 🦀 tropical_fish 🐠 fish 🐟 dolphin 🐬
  whale 🐳 shark 🦈 crocodile 🐊 t_rex 🦖 cherry_blossom 🌸 sunflower 🌻 rose 🌹 evergreen_tree 🌲 palm_tree 🌴 cactus 🌵
  mushroom 🍄 maple_leaf 🍁 rainbow 🌈 sunny ☀️ crescent_moon 🌙 cloud ☁️ cloud_rain 🌧️ thunder_cloud_rain ⛈️ cloud_snow 🌨️ ocean 🌊
  apple 🍎 tangerine 🍊 lemon 🍋 banana 🍌 watermelon 🍉 grapes 🍇 strawberry 🍓 cherries 🍒 peach 🍑 pineapple 🍍 tomato 🍅
  avocado 🥑 carrot 🥕 corn 🌽 hot_pepper 🌶️ potato 🥔 bread 🍞 cheese 🧀 egg 🥚 cooking 🍳 pancakes 🥞 hamburger 🍔 fries 🍟
  pizza 🍕 hotdog 🌭 sandwich 🥪 taco 🌮 ramen 🍜 spaghetti 🍝 sushi 🍣 rice_ball 🍙 dango 🍡 icecream 🍦 cake 🍰 birthday 🎂
  cookie 🍪 chocolate_bar 🍫 candy 🍬 lollipop 🍭 honey_pot 🍯 coffee ☕ tea 🍵 beer 🍺 wine_glass 🍷
  backpack 🎒 compass 🧭 map 🗺️ tent ⛺ camping 🏕️ mountain_snow 🏔️ house 🏠 hospital 🏥 convenience_store 🏪 bike 🚲
  steam_locomotive 🚂 sailboat ⛵ game_die 🎲 video_game 🎮 art 🎨 microphone 🎤 musical_note 🎵 notes 🎶 book 📖 scroll 📜
  pencil 📝 memo 📝 envelope ✉️ package 📦 key 🔑 old_key 🗝️ moneybag 💰 gem 💎 bell 🔔 mega 📣 alarm_clock ⏰ hourglass ⌛
  gift 🎁 ribbon 🎀 tada 🎉 confetti_ball 🎊 teddy_bear 🧸
  white_check_mark ✅ x ❌ exclamation ❗ question ❓ bangbang ‼️ interrobang ⁉️ warning ⚠️ no_entry_sign 🚫
  arrow_right ➡️ arrow_left ⬅️ arrow_up ⬆️ arrow_down ⬇️ arrows_counterclockwise 🔄 heavy_plus_sign ➕ heavy_minus_sign ➖
  ok 🆗 new 🆕 cool 🆒 red_circle 🔴 orange_circle 🟠 yellow_circle 🟡 green_circle 🟢 blue_circle 🔵 purple_circle 🟣`
  .trim().split(/\s+/).reduce((pairs, w, i, a) => (i % 2 ? pairs : [...pairs, [w, a[i + 1]]]), []));

/** The first :code: for an emoji (for the picker's tooltips), or ''. */
const CODE_OF = new Map();
for (const [name, e] of Object.entries(CODES)) if (!CODE_OF.has(e)) CODE_OF.set(e, name);
export const codeOf = e => CODE_OF.get(e) || '';

const isCommand = text => /^\s*\/(r|roll)\b/i.test(text);
const inCode = (text, i) => ((text.slice(0, i).match(/`/g) || []).length % 2) === 1;

/**
 * After a character is typed at `caret`: turns the :code: or face just finished into its emoji.
 * Returns { text, caret, start, original, emoji } (original is what was typed, for Backspace to
 * put back), or null when there's nothing to turn.
 */
export function convertTyped(text, caret) {
  if (isCommand(text)) return null;
  const before = text.slice(0, caret);
  const swap = (start, original, emoji, tail = '') => inCode(text, start) ? null
    : { text: text.slice(0, start) + emoji + tail + text.slice(caret), caret: start + emoji.length + tail.length, start, original, emoji };
  let m = before.match(/(?:^|[^\w:])(:[a-z0-9_+-]+:)$/i);
  if (m) {
    const e = CODES[m[1].slice(1, -1).toLowerCase()];
    if (e) return swap(caret - m[1].length, m[1], e);
  }
  m = before.match(/(?:^|\s)(\S+)(\s)$/);
  if (m && FACES[m[1]]) return swap(caret - m[1].length - 1, m[1] + m[2], FACES[m[1]], m[2]);
  return null;
}

/** On send: a face left last in the message, with no space typed after it. `keep(start)` skips one put back. */
export function convertLast(text, keep = () => false) {
  if (isCommand(text)) return text;
  const m = text.match(/(?:^|\s)(\S+)$/);
  if (!m || !FACES[m[1]]) return text;
  const start = text.length - m[1].length;
  return inCode(text, start) || keep(start) ? text : text.slice(0, start) + FACES[m[1]];
}

/**
 * Like convertTyped, for text inserted from `from` to `caret` in one go (a phone keyboard can put
 * in a whole word and its space). Returns { text, caret, last } or null; last is the turn that
 * ends at the caret (for Backspace to put back), if any.
 */
export function convertSpan(text, from, caret) {
  let last = null, changed = false;
  for (let i = Math.max(0, from) + 1; i <= caret; i++) {
    const r = convertTyped(text, i);
    if (!r) continue;
    caret += r.text.length - text.length;
    text = r.text; i = r.caret; last = r; changed = true;
  }
  return changed ? { text, caret, last: last && last.caret === caret ? last : null } : null;
}
