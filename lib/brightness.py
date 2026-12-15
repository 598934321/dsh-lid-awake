#!/usr/bin/python3
"""Get/set only the built-in display backlight via DisplayServices.

Used instead of pmset displaysleepnow: display sleep locks the macOS session
(CGSSessionScreenIsLocked), which blocks DSH computer-use tools. Setting the
backlight to 0 keeps the display logically awake so CUA can keep working.
"""
import ctypes
import sys

CG = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
CG.CGMainDisplayID.restype = ctypes.c_uint32
DS = ctypes.CDLL('/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices')
DS.DisplayServicesGetBrightness.argtypes = [ctypes.c_uint32, ctypes.POINTER(ctypes.c_float)]
DS.DisplayServicesGetBrightness.restype = ctypes.c_int
DS.DisplayServicesSetBrightness.argtypes = [ctypes.c_uint32, ctypes.c_float]
DS.DisplayServicesSetBrightness.restype = ctypes.c_int

display = CG.CGMainDisplayID()


def get():
    value = ctypes.c_float(-1)
    rc = DS.DisplayServicesGetBrightness(display, ctypes.byref(value))
    if rc != 0:
        raise SystemExit(f'DisplayServicesGetBrightness failed: {rc}')
    return float(value.value)


def put(value):
    rc = DS.DisplayServicesSetBrightness(display, ctypes.c_float(value))
    if rc != 0:
        raise SystemExit(f'DisplayServicesSetBrightness failed: {rc}')
    return get()


def main():
    if len(sys.argv) == 2 and sys.argv[1] == 'get':
        print(f"{get():.9f}")
        return
    if len(sys.argv) == 3 and sys.argv[1] == 'set':
        value = float(sys.argv[2])
        if not (0.0 <= value <= 1.0):
            raise SystemExit('brightness must be within 0..1')
        print(f"{put(value):.9f}")
        return
    raise SystemExit('usage: brightness.py get | set <0..1>')


if __name__ == '__main__':
    main()
