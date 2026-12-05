"""Clicks and keys on an X display through XTest, for filming demos.
usage: xinput.py click X Y | key NAME [NAME...] | type TEXT"""
import ctypes, sys, time
x = ctypes.CDLL('libX11.so.6'); t = ctypes.CDLL('libXtst.so.6')
x.XOpenDisplay.restype = ctypes.c_void_p
x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
x.XStringToKeysym.restype = ctypes.c_ulong
for f in ('XTestFakeMotionEvent', 'XTestFakeButtonEvent', 'XTestFakeKeyEvent'):
    getattr(t, f).argtypes = [ctypes.c_void_p] + [ctypes.c_int] * (3 if f == 'XTestFakeMotionEvent' else 2) + [ctypes.c_ulong]
x.XFlush.argtypes = [ctypes.c_void_p]
d = x.XOpenDisplay(None)
def key(name):
    code = x.XKeysymToKeycode(d, x.XStringToKeysym(name.encode()))
    t.XTestFakeKeyEvent(d, code, 1, 0); t.XTestFakeKeyEvent(d, code, 0, 0); x.XFlush(d); time.sleep(0.05)
cmd = sys.argv[1]
if cmd == 'click':
    t.XTestFakeMotionEvent(d, -1, int(sys.argv[2]), int(sys.argv[3]), 0); x.XFlush(d); time.sleep(0.15)
    t.XTestFakeButtonEvent(d, 1, 1, 0); t.XTestFakeButtonEvent(d, 1, 0, 0)
elif cmd == 'move':
    t.XTestFakeMotionEvent(d, -1, int(sys.argv[2]), int(sys.argv[3]), 0)
elif cmd == 'key':
    for k in sys.argv[2:]: key(k)
x.XFlush(d)
