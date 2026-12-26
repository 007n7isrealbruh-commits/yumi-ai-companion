#!/usr/bin/env python3
"""
Lightweight development server for frontend assets with strict no-cache headers.
Ensures mobile browsers and desktop clients always load fresh code and models.
"""
import http.server
import os
import sys

class NoCacheHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5500
    target_dir = sys.argv[2] if len(sys.argv) > 2 else 'frontend'
    base_dir = os.path.dirname(os.path.abspath(__file__))
    serve_path = os.path.join(base_dir, target_dir)
    os.chdir(serve_path)
    server = http.server.ThreadingHTTPServer(('0.0.0.0', port), NoCacheHTTPRequestHandler)
    print(f"[Frontend Server] Serving {serve_path} on port {port} (No-Cache active)")
    server.serve_forever()
