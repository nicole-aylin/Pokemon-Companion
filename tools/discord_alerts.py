"""Discord alerts: pings players on Discord when something needs them and the app is closed.

Run on a schedule by GitHub Actions (.github/workflows/discord-alerts.yml), every 30 minutes. It
makes the same checks as the app's alert strip (js/alerts.js):

- Chat: a message from someone else has sat unread for 2 hours. Whispers count; their words are
  never posted, only that there is something unread.
- Trades: a trade has been offered to one of the player's trainers.
- Battles: it's the player's turn in a battle and nothing has happened in it for 2 hours.

Each alert is posted once (alertState/<campaign> in Firestore records what was sent), as one
message per campaign that @mentions each player it's for.

One ping of each kind at a time: once a player has been pinged about the chat, a trade or a battle,
nothing more of that kind is posted for them until they've been back in the app
(private_<email>/alerts, active: when they last had it in front, saved by js/alerts.js
noteActive). So a long absence brings at most three pings. What comes up meanwhile counts as sent
without a ping, and waits for them in the app's alert strip, so coming back never brings a burst
of old news. alertState keeps pinged { "<email>|<kind>": when }.

Settings, from the environment (GitHub secrets):
  FIREBASE_SERVICE_ACCOUNT  the Firebase service account key (the JSON file, whole)
  ALERTS_CONFIG             which campaigns to check, where to post and who is who on Discord:
    {
      "app": "https://nicole-aylin.github.io/Pokemon-Companion/",
      "campaigns": {
        "<campaign id>": {
          "webhook": "https://discord.com/api/webhooks/...",
          "players": { "player@gmail.com": "<their Discord user id>" }
        }
      }
    }
  A member with no Discord id isn't pinged. A player who unticks "Ping me on Discord" in the
  app's Chat settings isn't either (private_<email>/alerts, discord: false).

Reads: per campaign and run, at most about 35 + 7 per member documents (the record, meta/turns,
trades saved in the last 60 days, the newest 30 chat messages, each player's newest 5 whispers,
read marker and alert settings, and the sent list). For a campaign of five that's about 70 a run,
or about 3,400 of Spark's 50,000 a day at one run every 30 minutes.

  python tools/discord_alerts.py            check and post
  python tools/discord_alerts.py --dry-run  check and print, post and save nothing
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.request

HOUR = 3600_000
DAY = 24 * HOUR
ALERT_AFTER = 2 * HOUR          # js/alerts.js ALERT_AFTER
TURNS_KEEP = 30 * DAY           # js/alerts.js TURNS_KEEP: a battle entry older than this is left open
CHAT_KEEP = 7 * DAY             # unread chat older than this is old news: never pinged
TRADE_KEEP = 60 * DAY           # trades are read back this far (by their last save)
SENT_KEEP = 60 * DAY            # how long a sent alert is remembered
CHAT_READ = 30                  # newest chat messages read each run
WHISPER_READ = 5                # newest whispers read per member


def now_ms() -> int:
    return int(time.time() * 1000)


def ago(ms: int) -> str:
    """The same wording as js/alerts.js ago()."""
    h = ms // HOUR
    if h >= 48:
        return f"{h // 24} days"
    if h >= 1:
        return f"{h} hour{'' if h == 1 else 's'}"
    m = max(1, ms // 60_000)
    return f"{m} minute{'' if m == 1 else 's'}"


def discord_safe(s) -> str:
    """Escapes Discord markdown and mentions in text typed in the app (js/days.js discordSafe)."""
    return re.sub(r"([\\*_~`|\[\]])", r"\\\1", str(s if s is not None else "")).replace("@", "@\u200b")


def name_of(m: dict) -> str:
    return (m.get("as") or {}).get("name") or str(m.get("by") or "").split("@")[0] or "Someone"


def decide(camp: dict, now: int) -> list[dict]:
    """
    What needs each member now: [{ email, key, kind, text }].

    camp: { owner, members [emails], chat [msg], whispers {email: [msg]}, trades [trade],
            turns {battle id: entry}, seen {email: ms} (the newest chat time they've read) }
    A message is { id, by, at, as? }; a trade and a turns entry are as in js/trades.js and js/alerts.js.
    """
    owner = camp["owner"]
    out = []
    for me in camp["members"]:
        # chat: the public chat and the whispers this member can read, from someone else
        msgs = list(camp["chat"])
        if me == owner:
            for e, ws in camp["whispers"].items():
                msgs += ws
        else:
            msgs += camp["whispers"].get(me, [])
        read = camp["seen"].get(me, 0)
        unread = sorted((m for m in msgs if m.get("by") and m["by"] != me and (m.get("at") or 0) > read), key=lambda m: m["at"])
        if unread and ALERT_AFTER <= now - unread[0]["at"] < CHAT_KEEP:
            first = unread[0]
            n = len(unread)
            count = f"{n}+" if n >= CHAT_READ else str(n)   # only the newest are read
            out.append({"email": me, "key": f"chat:{first['id']}", "kind": "chat",
                        "text": f"{count} unread chat message{'' if n == 1 else 's'}. {discord_safe(name_of(first))} wrote {ago(now - first['at'])} ago."})
        # trades offered to this member's trainers (js/alerts.js answererOf)
        for t in camp["trades"]:
            if t.get("status") != "offered" or t.get("npc") or t.get("by") == me:
                continue
            answerer = str((t.get("b") or {}).get("owner") or owner).lower()
            if answerer != me:
                continue
            out.append({"email": me, "key": f"trade:{t['id']}", "kind": "trade",
                        "text": f"{discord_safe((t.get('a') or {}).get('name') or 'Someone')} has offered {discord_safe((t.get('b') or {}).get('name') or 'you')} a trade."})
        # battles waiting on this member's turn
        for bid, e in camp["turns"].items():
            since = (e or {}).get("since") or 0
            if not e or e.get("who") != me or not (ALERT_AFTER <= now - since < TURNS_KEEP):
                continue
            out.append({"email": me, "key": f"battle:{bid}:{e.get('cid')}:{since}", "kind": "battle",
                        "text": f"It's {discord_safe(e.get('name') or 'your')}'s turn in {discord_safe(e.get('title') or 'a battle')}. Nothing has happened for {ago(now - since)}."})
    return out


def sort_out(alerts: list[dict], sent: dict, players: dict, opted_out: set, active: dict, pinged: dict) -> tuple[list[dict], list[dict]]:
    """
    Splits the alerts not sent before, for members with a Discord id who want pings, into
    (ping now, count as sent without a ping). A member already pinged about that kind of alert
    since they were last in the app (pinged["email|kind"] > active[email]) isn't pinged about it
    again: it's counted as sent.
    """
    ping, quiet = [], []
    for a in alerts:
        e = a["email"]
        if f"{e}|{a['key']}" in sent or not players.get(e) or e in opted_out:
            continue
        (quiet if pinged.get(f"{e}|{a['kind']}", 0) > active.get(e, 0) else ping).append(a)
    return ping, quiet


def message(camp_name: str, alerts: list[dict], players: dict, app_url: str = "") -> dict:
    """One Discord webhook message for a campaign's alerts. Only the people named are mentioned."""
    icon = {"chat": "💬", "trade": "🔁", "battle": "⚔️"}
    lines = [f"**{discord_safe(camp_name)}**"]
    ids = []
    for a in alerts:
        uid = str(players[a["email"]])
        if uid not in ids:
            ids.append(uid)
        lines.append(f"{icon.get(a['kind'], '•')} <@{uid}> {a['text']}")
    if app_url:
        lines.append(f"<{app_url}>")
    content = "\n".join(lines)
    if len(content) > 1990:
        content = content[:1980] + "\n…"
    return {"content": content, "allowed_mentions": {"parse": [], "users": ids[:100]}}


def remember(sent: dict, alerts: list[dict], now: int) -> dict:
    """The sent list with these alerts added and ones past SENT_KEEP dropped."""
    kept = {k: v for k, v in sent.items() if now - v < SENT_KEEP}
    for a in alerts:
        kept[f"{a['email']}|{a['key']}"] = now
    return kept


# ---------------------------------------------------------------- Firestore
def unpack(snap) -> dict | None:
    """A campaign document as the app reads it (js/backend.js unpack): the JSON, with id, by, updated and owner beside it."""
    x = snap.to_dict() or {}
    try:
        v = json.loads(x["json"]) if isinstance(x.get("json"), str) else dict(x)
    except (ValueError, TypeError):
        return None
    if not isinstance(v, dict):
        return None
    v["id"] = snap.id
    for k in ("by", "updated", "owner"):
        if k in x:
            v[k] = x[k]
    return v


def load(db, cid: str, now: int) -> dict | None:
    """Reads what decide() needs for one campaign, or None if it's gone or archived."""
    from google.cloud.firestore_v1.base_query import FieldFilter
    from google.cloud import firestore

    rec = db.collection("campaigns").document(cid).get()
    if not rec.exists:
        return None
    r = rec.to_dict()
    if r.get("archived"):
        return None
    base = db.collection("campaigns").document(cid)
    members = [str(e).lower() for e in r.get("members") or []]
    owner = str(r.get("ownerEmail") or "").lower()

    def newest(coll, n):
        q = base.collection(coll).order_by("updated", direction=firestore.Query.DESCENDING).limit(n)
        return [d for d in (unpack(s) for s in q.stream()) if d]

    turns = base.collection("meta").document("turns").get()
    trades = [d for d in (unpack(s) for s in base.collection("trades").where(filter=FieldFilter("updated", ">=", now - TRADE_KEEP)).stream()) if d]
    seen_docs = {s.id: unpack(s) for s in base.collection("seen").stream()}
    seen, active, opted_out, whispers = {}, {}, set(), {}
    for e in members:
        prefs = base.collection(f"private_{e}").document("alerts").get()
        p = unpack(prefs) if prefs.exists else {}
        if (p or {}).get("discord") is False:
            opted_out.add(e)
        seen[e] = max((seen_docs.get(e) or {}).get("at") or 0, (p or {}).get("chatSeen") or 0)
        active[e] = (p or {}).get("active") or 0
        whispers[e] = newest(f"whispers_{e}", WHISPER_READ) if e != owner else []
    return {
        "name": r.get("name") or "Campaign", "owner": owner, "members": members,
        "chat": newest("chat", CHAT_READ), "whispers": whispers, "trades": trades,
        "turns": ((unpack(turns) or {}).get("battles") or {}) if turns.exists else {},
        "seen": seen, "active": active, "opted_out": opted_out,
    }


def post(webhook: str, body: dict) -> None:
    req = urllib.request.Request(webhook, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "TasmereCompanionAlerts/1.0"})
    with urllib.request.urlopen(req, timeout=20) as res:
        res.read()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="print what would be posted; post and save nothing")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")   # a Windows console can't print the emoji

    config = json.loads(os.environ.get("ALERTS_CONFIG") or "{}")
    key = json.loads(os.environ.get("FIREBASE_SERVICE_ACCOUNT") or "{}")
    if not config.get("campaigns") or not key:
        print("ALERTS_CONFIG or FIREBASE_SERVICE_ACCOUNT is missing: nothing to do (SETUP.md → Discord alerts).")
        return 0

    from google.cloud import firestore
    from google.oauth2 import service_account
    creds = service_account.Credentials.from_service_account_info(key)
    db = firestore.Client(project=key.get("project_id"), credentials=creds)

    now = now_ms()
    failed = 0
    for cid, c in config["campaigns"].items():
        players = {str(e).lower(): v for e, v in (c.get("players") or {}).items()}
        try:
            camp = load(db, cid, now)
            if camp is None:
                print(f"{cid}: not found or archived, skipped")
                continue
            state_ref = db.collection("alertState").document(cid)
            state = state_ref.get()
            saved = (state.to_dict() or {}) if state.exists else {}
            sent, pinged = saved.get("sent", {}), saved.get("pinged", {})
            due, quiet = sort_out(decide(camp, now), sent, players, camp["opted_out"], camp["active"], pinged)
            print(f"{cid} ({camp['name']}): {len(due)} to ping, {len(quiet)} held (that kind already pinged since they were last in the app)")
            if not due and not quiet:
                continue
            if due:
                body = message(camp["name"], due, players, config.get("app", ""))
                if args.dry_run:
                    print(body["content"])
                else:
                    post(c["webhook"], body)
            if args.dry_run:
                continue
            for a in due:
                pinged[f"{a['email']}|{a['kind']}"] = now
            state_ref.set({"sent": remember(sent, due + quiet, now), "pinged": pinged, "at": now})
        except Exception as err:   # one campaign failing (a bad webhook, a Firestore error) never stops the others
            failed += 1
            print(f"{cid}: failed: {err}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
