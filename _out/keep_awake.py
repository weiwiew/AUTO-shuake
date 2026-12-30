import ctypes, time, sys
ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x1
ES_DISPLAY_REQUIRED = 0x2
hours = float(sys.argv[1]) if len(sys.argv) > 1 else 14.0
def hold():
    ctypes.windll.kernel32.SetThreadExecutionState(
        ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)
hold()
end = time.time() + hours * 3600
while time.time() < end:
    time.sleep(45)
    hold()
print("keep_awake done")
