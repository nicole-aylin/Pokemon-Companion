"""Tests of build_map.py's line helpers and serve.py's file types."""
import io
import unittest
from unittest import mock

import helpers  # noqa: F401
import build_map as M
import serve


class Lines(unittest.TestCase):
    def test_slug_matches_build_region(self):
        import build_region
        for s in ['Route 1: The Coast Road', 'Kate’s *Inn*', 'The harbour warehouse']:
            self.assertEqual(M.slug(s), build_region.slug(s))

    def test_simplify_drops_points_on_the_line(self):
        self.assertEqual(M.simplify([(0, 0), (5, 0.2), (10, 0)]), [(0, 0), (10, 0)])
        self.assertEqual(M.simplify([(0, 0), (5, 5), (10, 0)]), [(0, 0), (5, 5), (10, 0)], 'a corner stays')
        self.assertEqual(M.simplify([(0, 0), (1, 1)]), [(0, 0), (1, 1)])
        self.assertEqual(M.simplify([]), [])

    def test_simplify_keeps_the_ends_and_order(self):
        zig = [(i, (i % 2) * 3) for i in range(11)]
        s = M.simplify(zig)
        self.assertEqual([s[0], s[-1]], [zig[0], zig[-1]])
        self.assertEqual(s, sorted(s), 'in order along the line')
        self.assertEqual(s, zig, 'every zig is more than the tolerance')

    def test_simplify_a_closed_loop(self):
        loop = [(0, 0), (10, 0), (10, 10), (0, 10), (0, 0)]
        self.assertEqual(M.simplify(loop), loop, 'start and end at the same point')

    def test_flat_lines_for_firestore(self):
        self.assertEqual(M.flat([(0.04, 1.26), (5, 0.1), (10.55, 0)]), [0.0, 1.3, 10.6, 0])


class Serve(unittest.TestCase):
    def handler(self):
        h = serve.Handler.__new__(serve.Handler)   # no socket: only the methods are used
        return h

    def test_modules_and_styles_get_the_types_browsers_need(self):
        h = self.handler()
        self.assertEqual(h.guess_type('js/app.js'), 'text/javascript')
        self.assertEqual(h.guess_type('CSS/APP.CSS'), 'text/css')
        self.assertEqual(h.guess_type('a/b.webmanifest'), 'application/manifest+json')
        self.assertEqual(h.guess_type('index.html'), 'text/html')

    def test_nothing_is_cached(self):
        h = self.handler()
        h.request_version = 'HTTP/1.1'
        h._headers_buffer = []
        h.wfile = io.BytesIO()
        with mock.patch('http.server.SimpleHTTPRequestHandler.end_headers') as end:
            h.end_headers()
        self.assertIn(b'Cache-Control: no-store', b''.join(h._headers_buffer))
        end.assert_called_once()

    def test_it_serves_the_app_folder(self):
        self.assertTrue((serve.APP / 'index.html').exists())


if __name__ == '__main__':
    unittest.main()
