"""Serves the app on http://127.0.0.1:8765 for testing on this computer.

    python app/tools/serve.py [port]

Python's own server takes file types from the Windows registry, which often says .js is
text/plain, and browsers refuse to run modules served that way. This sets the types itself
and turns off caching, so a reload always shows the latest files.
"""
import http.server
import sys
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
TYPES = {
    '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.html': 'text/html', '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json',
}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(APP), **kw)

    def guess_type(self, path):
        return TYPES.get(Path(str(path)).suffix.lower()) or super().guess_type(path)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print(f'Serving {APP} on http://127.0.0.1:{port}')
    http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
