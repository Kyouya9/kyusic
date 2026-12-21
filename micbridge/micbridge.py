"""MicBridge — تطبيق خفيف: يلتقط صوت السماعة ويرسله للمايك الافتراضي (كابل)."""
import threading, tkinter as tk
from tkinter import ttk
import soundcard as sc

RATE, BLOCK = 48000, 1024
running = threading.Event()

def worker(src_name, dst_name, status):
    try:
        src = sc.get_microphone(src_name, include_loopback=True)   # التقاط صوت السماعة
        dst = sc.get_speaker(dst_name)                             # الكابل الافتراضي
        with src.recorder(samplerate=RATE, blocksize=BLOCK) as r, \
             dst.player(samplerate=RATE, blocksize=BLOCK) as p:
            status.set("يعمل ✓")
            while running.is_set():
                p.play(r.record(numframes=BLOCK))
    except Exception as e:
        status.set(f"خطأ: {e}")
    running.clear()

def main():
    root = tk.Tk(); root.title("MicBridge"); root.geometry("340x190"); root.resizable(False, False)
    names = [s.name for s in sc.all_speakers()]
    src, dst, status = tk.StringVar(), tk.StringVar(), tk.StringVar(value="متوقف")
    cable = next((n for n in names if "cable" in n.lower() or "kyusic" in n.lower()), "")
    default = sc.default_speaker().name
    src.set(default); dst.set(cable)
    for text, var in (("الصوت المراد التقاطه (سماعتك)", src), ("المايك الافتراضي (الكابل)", dst)):
        ttk.Label(root, text=text).pack(anchor="w", padx=12, pady=(10, 0))
        ttk.Combobox(root, textvariable=var, values=names, state="readonly", width=44).pack(padx=12)
    btn = ttk.Button(root)
    def toggle():
        if running.is_set():
            running.clear(); btn.config(text="تشغيل"); status.set("متوقف")
        elif src.get() and dst.get() and src.get() != dst.get():
            running.set(); btn.config(text="إيقاف")
            threading.Thread(target=worker, args=(src.get(), dst.get(), status), daemon=True).start()
        else: status.set("اختر جهازين مختلفين")
    btn.config(text="تشغيل", command=toggle); btn.pack(pady=12)
    ttk.Label(root, textvariable=status).pack()
    root.mainloop(); running.clear()

if __name__ == "__main__":
    main()
