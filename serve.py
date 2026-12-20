#!/usr/bin/env python3
"""VisualFlow Studio's dev server: http.server, minus the caching.

`python -m http.server` sends no Cache-Control, so a browser falls back to a
heuristic freshness lifetime and will happily serve the css or js it fetched
before an edit. From the outside that is indistinguishable from a fix that
did not work, which is a bad way to spend an afternoon. The whole point of
this file is one response header.

Same arguments as http.server, so start.bat can call either one:
    python serve.py [port] [--bind ADDR] [--directory DIR]
"""

import argparse
import contextlib
import functools
import socket
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCacheHandler(SimpleHTTPRequestHandler):
    """SimpleHTTPRequestHandler that asks browsers to keep nothing."""

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()


class Server(ThreadingHTTPServer):
    # Without this a restart on the same port dies with "address already in
    # use" for as long as the old socket sits in TIME_WAIT.
    allow_reuse_address = True

    address_family = socket.AF_INET


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('port', nargs='?', type=int, default=8765)
    ap.add_argument('--bind', '-b', default='127.0.0.1')
    ap.add_argument('--directory', '-d', default=None)
    args = ap.parse_args(argv)

    handler = NoCacheHandler
    if args.directory:
        handler = functools.partial(NoCacheHandler, directory=args.directory)

    with Server((args.bind, args.port), handler) as httpd:
        print('VisualFlow Studio on http://%s:%d/index.html  (no-store)'
              % (args.bind, args.port))
        with contextlib.suppress(KeyboardInterrupt):
            httpd.serve_forever()
        print('\nstopped.')


if __name__ == '__main__':
    sys.exit(main())
