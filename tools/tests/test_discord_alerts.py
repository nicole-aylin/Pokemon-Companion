"""Tests of the Discord alert checks (tools/discord_alerts.py), with no Firestore or Discord."""
import unittest

import helpers  # noqa: F401  (puts tools/ on the import path)
import discord_alerts as D

H = D.HOUR
NOW = 1_800_000_000_000
GM, PAT, SAM = "gm@x", "pat@x", "sam@x"


def camp(**over):
    c = {"owner": GM, "members": [GM, PAT, SAM], "chat": [], "whispers": {}, "trades": [], "turns": {}, "seen": {}}
    c.update(over)
    return c


def keys(alerts, who=None):
    return [a["key"] for a in alerts if who is None or a["email"] == who]


class Chat(unittest.TestCase):
    def test_unread_for_two_hours_alerts_everyone_else(self):
        c = camp(chat=[{"id": "m1", "by": SAM, "at": NOW - 3 * H}])
        a = D.decide(c, NOW)
        self.assertEqual(keys(a, PAT), ["chat:m1"])
        self.assertEqual(keys(a, GM), ["chat:m1"])
        self.assertEqual(keys(a, SAM), [])   # not for your own message
        self.assertIn("3 hours ago", a[0]["text"])

    def test_not_before_two_hours_or_once_read(self):
        self.assertEqual(D.decide(camp(chat=[{"id": "m1", "by": SAM, "at": NOW - H}]), NOW), [])
        read = camp(chat=[{"id": "m1", "by": SAM, "at": NOW - 3 * H}], seen={PAT: NOW - 3 * H, GM: NOW})
        self.assertEqual(keys(D.decide(read, NOW)), [])

    def test_keyed_by_the_oldest_unread(self):
        c = camp(chat=[{"id": "m2", "by": GM, "at": NOW - 10 * 60_000}, {"id": "m1", "by": SAM, "at": NOW - 5 * H}])
        a = [x for x in D.decide(c, NOW) if x["email"] == PAT]
        self.assertEqual(keys(a), ["chat:m1"])
        self.assertTrue(a[0]["text"].startswith("2 unread chat messages"))

    def test_old_news_is_never_pinged(self):
        self.assertEqual(D.decide(camp(chat=[{"id": "m1", "by": SAM, "at": NOW - 8 * D.DAY}]), NOW), [])

    def test_whispers_reach_only_their_player_and_the_owner(self):
        c = camp(whispers={PAT: [{"id": "w1", "by": GM, "at": NOW - 3 * H}], SAM: [{"id": "w2", "by": SAM, "at": NOW - 3 * H}]})
        a = D.decide(c, NOW)
        self.assertEqual(keys(a, PAT), ["chat:w1"])
        self.assertEqual(keys(a, GM), ["chat:w2"])
        self.assertEqual(keys(a, SAM), [])

    def test_names_are_escaped(self):
        c = camp(chat=[{"id": "m1", "by": SAM, "at": NOW - 3 * H, "as": {"name": "@everyone *Bold*"}}])
        text = D.decide(c, NOW)[0]["text"]
        self.assertNotIn("@everyone", text)
        self.assertIn("\\*Bold\\*", text)


class Trades(unittest.TestCase):
    def trade(self, **over):
        t = {"id": "t1", "status": "offered", "by": SAM, "npc": "", "a": {"name": "Ash", "owner": SAM}, "b": {"name": "Misty", "owner": PAT}}
        t.update(over)
        return t

    def test_offered_trade_alerts_the_other_player_at_once(self):
        a = D.decide(camp(trades=[self.trade()]), NOW)
        self.assertEqual(keys(a), ["trade:t1"])
        self.assertEqual(a[0]["email"], PAT)
        self.assertEqual(a[0]["text"], "Ash has offered Misty a trade.")

    def test_answered_npc_and_own_trades_do_not(self):
        for t in (self.trade(status="accepted"), self.trade(npc="Joy"), self.trade(by=PAT)):
            self.assertEqual(D.decide(camp(trades=[t]), NOW), [], t)

    def test_a_trainer_with_no_player_is_the_owners(self):
        a = D.decide(camp(trades=[self.trade(b={"name": "Brock"})]), NOW)
        self.assertEqual([x["email"] for x in a], [GM])


class Battles(unittest.TestCase):
    def test_a_quiet_turn_alerts_whoever_plays_it(self):
        turns = {"b1": {"title": "Route 4", "cid": "c1", "name": "Pikachu", "who": PAT, "since": NOW - 2 * H}}
        a = D.decide(camp(turns=turns), NOW)
        self.assertEqual(keys(a), [f"battle:b1:c1:{NOW - 2 * H}"])
        self.assertEqual(a[0]["text"], "It's Pikachu's turn in Route 4. Nothing has happened for 2 hours.")

    def test_not_while_recent_or_long_abandoned(self):
        for since in (NOW - H, NOW - 31 * D.DAY):
            turns = {"b1": {"title": "R", "cid": "c1", "name": "P", "who": PAT, "since": since}}
            self.assertEqual(D.decide(camp(turns=turns), NOW), [])


class Sending(unittest.TestCase):
    def test_sent_once_only_to_players_with_ids_who_want_it(self):
        alerts = [{"email": PAT, "key": "trade:t1", "kind": "trade", "text": "x"},
                  {"email": SAM, "key": "trade:t2", "kind": "trade", "text": "y"},
                  {"email": GM, "key": "trade:t3", "kind": "trade", "text": "z"}]
        players = {PAT: "111", SAM: "222"}
        self.assertEqual(D.sort_out(alerts, {}, players, {SAM}, {}, {}), (alerts[:1], []))
        sent = D.remember({}, alerts[:1], NOW)
        self.assertEqual(D.sort_out(alerts[:1], sent, players, set(), {}, {}), ([], []))

    def test_one_ping_until_they_are_back_in_the_app(self):
        """Away for 12 hours with a new alert every 2: one ping, the rest held; back, pinged again."""
        players, sent, pinged, active = {PAT: "111"}, {}, {}, {PAT: NOW - D.DAY}
        pings = 0
        for i in range(6):
            t = NOW + i * 2 * H
            ping, quiet = D.sort_out([{"email": PAT, "key": f"trade:t{i}", "kind": "trade", "text": "x"}], sent, players, set(), active, pinged)
            pings += len(ping)
            for a in ping:
                pinged[f"{a['email']}|{a['kind']}"] = t
            sent = D.remember(sent, ping + quiet, t)
        self.assertEqual(pings, 1)
        self.assertEqual(len(sent), 6, "the held ones count as sent, so coming back brings no burst")
        active[PAT] = NOW + 12 * H   # back in the app
        ping, _ = D.sort_out([{"email": PAT, "key": "trade:t9", "kind": "trade", "text": "x"}], sent, players, set(), active, pinged)
        self.assertEqual(len(ping), 1)

    def test_one_ping_of_each_kind(self):
        """Away: a battle, then chat, then two more trades and another battle: one ping per kind."""
        players, sent, pinged, active = {PAT: "111"}, {}, {}, {PAT: NOW - D.DAY}
        waves = [["trade:t1", "battle:b1"], ["chat:m1", "trade:t2"], ["trade:t3", "battle:b2", "chat:m2"]]
        pinged_keys = []
        for i, wave in enumerate(waves):
            alerts = [{"email": PAT, "key": k, "kind": k.split(":")[0], "text": k} for k in wave]
            ping, quiet = D.sort_out(alerts, sent, players, set(), active, pinged)
            pinged_keys += [a["key"] for a in ping]
            for a in ping:
                pinged[f"{a['email']}|{a['kind']}"] = NOW + i * H
            sent = D.remember(sent, ping + quiet, NOW + i * H)
        self.assertEqual(pinged_keys, ["trade:t1", "battle:b1", "chat:m1"])

    def test_several_at_once_are_one_ping(self):
        alerts = [{"email": PAT, "key": k, "kind": "trade", "text": k} for k in ("a", "b")]
        ping, quiet = D.sort_out(alerts, {}, {PAT: "111"}, set(), {}, {})
        self.assertEqual((len(ping), quiet), (2, []))
        self.assertEqual(D.message("C", ping, {PAT: "111"})["content"].count("<@111>"), 2)

    def test_remember_forgets_old(self):
        sent = D.remember({"old": NOW - 61 * D.DAY, "new": NOW - D.DAY}, [], NOW)
        self.assertEqual(list(sent), ["new"])

    def test_message_mentions_only_the_players_named(self):
        alerts = [{"email": PAT, "key": "k", "kind": "battle", "text": "Your turn."}]
        body = D.message("Wednesday *game*", alerts, {PAT: "111"}, "https://example.test/app/")
        self.assertEqual(body["allowed_mentions"], {"parse": [], "users": ["111"]})
        self.assertIn("<@111> Your turn.", body["content"])
        self.assertIn("Wednesday \\*game\\*", body["content"])
        self.assertTrue(body["content"].endswith("<https://example.test/app/>"))


class Unpack(unittest.TestCase):
    def test_fields_beside_the_json_win(self):
        class Snap:
            id = "doc1"
            def to_dict(self):
                return {"json": '{"by": "liar@x", "text": "hi", "id": "other"}', "by": PAT, "updated": 5}
        self.assertEqual(D.unpack(Snap()), {"by": PAT, "text": "hi", "id": "doc1", "updated": 5})


if __name__ == "__main__":
    unittest.main()
