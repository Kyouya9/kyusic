# MicBridge
تطبيق صغير (≈100 سطر Python/Tkinter) يلتقط صوت السماعة ويرسله للمايك الافتراضي.

1. ثبّت VB-Cable (Windows) أو أنشئ null sink (Linux).
2. `pip install soundcard numpy`
3. `python micbridge.py` — اختر سماعتك + الكابل ثم "تشغيل".
4. اجعل Discord/اللعبة تستخدم الكابل كمايك.

بناء exe صغير: `pip install pyinstaller && pyinstaller --onefile --noconsole micbridge.py`
