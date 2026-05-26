#!/usr/bin/env python3
"""
update_extension.py — утилита автообновления AI Debug Agent
Использование:
  python update_extension.py                    # обновить из последнего ZIP в папке
  python update_extension.py path/to/file.zip  # обновить из конкретного ZIP
"""

import os
import sys
import json
import glob
import shutil
import zipfile
import subprocess
import urllib.request
import urllib.error

# ── Настройки ────────────────────────────────────────────────────────────────

# Папка куда распакованы файлы расширения (измени под свой путь)
EXTENSION_DIR = os.path.dirname(os.path.abspath(__file__))

# Порт Chrome DevTools (запусти Chrome с --remote-debugging-port=9222)
CDP_PORT = 9222

# ── Основная логика ───────────────────────────────────────────────────────────

def find_latest_zip():
    """Найти последний ZIP с расширением рядом со скриптом."""
    pattern = os.path.join(os.path.dirname(EXTENSION_DIR), "*.zip")
    zips = glob.glob(pattern)
    if not zips:
        pattern2 = os.path.join(os.path.expanduser("~"), "Downloads", "ai-debug-agent*.zip")
        zips = glob.glob(pattern2)
    if not zips:
        return None
    return max(zips, key=os.path.getmtime)


def extract_zip(zip_path):
    """Распаковать ZIP во временную папку и вернуть путь к файлам расширения."""
    import tempfile
    tmp = tempfile.mkdtemp(prefix="ext_update_")
    with zipfile.ZipFile(zip_path, 'r') as z:
        z.extractall(tmp)
    # Ищем папку с manifest.json
    for root, dirs, files in os.walk(tmp):
        if 'manifest.json' in files:
            return root
    return None


def copy_files(src_dir, dst_dir):
    """Скопировать файлы расширения в целевую папку."""
    copied = []
    for fname in os.listdir(src_dir):
        src = os.path.join(src_dir, fname)
        dst = os.path.join(dst_dir, fname)
        if os.path.isfile(src):
            shutil.copy2(src, dst)
            copied.append(fname)
    return copied


def get_extension_id():
    """Прочитать ID расширения из manifest.json (если есть) или найти по имени."""
    # Chrome хранит расширения в профиле пользователя
    possible_paths = [
        os.path.expanduser("~/AppData/Local/Google/Chrome/User Data/Default/Extensions"),
        os.path.expanduser("~/.config/google-chrome/Default/Extensions"),
        os.path.expanduser("~/Library/Application Support/Google/Chrome/Default/Extensions"),
    ]
    ext_name = "AI Debug Companion"
    for base in possible_paths:
        if not os.path.exists(base):
            continue
        for ext_id in os.listdir(base):
            ext_path = os.path.join(base, ext_id)
            for ver in os.listdir(ext_path):
                mf = os.path.join(ext_path, ver, "manifest.json")
                if os.path.exists(mf):
                    try:
                        with open(mf) as f:
                            data = json.load(f)
                        if data.get("name") == ext_name:
                            return ext_id
                    except Exception:
                        pass
    return None


def reload_extension_via_cdp(ext_id):
    """Перезагрузить расширение через Chrome DevTools Protocol."""
    try:
        # Получаем список вкладок
        url = f"http://localhost:{CDP_PORT}/json"
        with urllib.request.urlopen(url, timeout=3) as r:
            tabs = json.loads(r.read())
    except Exception as e:
        print(f"  ⚠ CDP недоступен: {e}")
        print(f"  Запусти Chrome с флагом: --remote-debugging-port={CDP_PORT}")
        return False

    # Ищем вкладку chrome://extensions/ или используем первую
    target = None
    for tab in tabs:
        if "extensions" in tab.get("url", ""):
            target = tab
            break
    if not target and tabs:
        target = tabs[0]

    if not target:
        print("  ⚠ Нет доступных вкладок")
        return False

    ws_url = target.get("webSocketDebuggerUrl")
    if not ws_url:
        print("  ⚠ WebSocket URL недоступен")
        return False

    # Отправляем команду через WebSocket
    try:
        import websocket  # pip install websocket-client
    except ImportError:
        print("  ⚠ Установи websocket-client: pip install websocket-client")
        return False

    try:
        ws = websocket.create_connection(ws_url, timeout=5)
        cmd = json.dumps({
            "id": 1,
            "method": "Runtime.evaluate",
            "params": {
                "expression": f"chrome.runtime.reload()",
                "awaitPromise": False
            }
        })
        ws.send(cmd)
        ws.close()
        return True
    except Exception as e:
        print(f"  ⚠ WebSocket ошибка: {e}")
        return False


def open_extensions_page():
    """Открыть chrome://extensions/ для ручного обновления."""
    try:
        url = f"http://localhost:{CDP_PORT}/json/new?chrome://extensions/"
        urllib.request.urlopen(url, timeout=3)
        return True
    except Exception:
        pass
    # Fallback — открыть через subprocess
    try:
        subprocess.Popen(["chrome", "chrome://extensions/"], shell=True)
    except Exception:
        pass
    return False


def main():
    print("🔄 AI Debug Agent — Auto Updater")
    print("=" * 40)

    # Определяем ZIP
    if len(sys.argv) > 1:
        zip_path = sys.argv[1]
    else:
        zip_path = find_latest_zip()

    if zip_path and os.path.exists(zip_path):
        print(f"📦 ZIP: {os.path.basename(zip_path)}")
        src_dir = extract_zip(zip_path)
        if not src_dir:
            print("❌ Не удалось найти manifest.json в ZIP")
            sys.exit(1)
        copied = copy_files(src_dir, EXTENSION_DIR)
        print(f"✅ Скопировано файлов: {len(copied)}")
        for f in copied:
            print(f"   • {f}")
        shutil.rmtree(os.path.dirname(src_dir), ignore_errors=True)
    else:
        print("ℹ  ZIP не найден — файлы расширения уже на месте")

    # Читаем версию
    mf_path = os.path.join(EXTENSION_DIR, "manifest.json")
    if os.path.exists(mf_path):
        with open(mf_path) as f:
            data = json.load(f)
        print(f"📋 Версия: {data.get('version', '?')}")

    # Перезагружаем расширение
    print("\n🔃 Перезагружаем расширение...")
    ext_id = get_extension_id()
    if ext_id:
        print(f"   ID расширения: {ext_id}")

    reloaded = reload_extension_via_cdp(ext_id)
    if reloaded:
        print("✅ Расширение перезагружено!")
    else:
        print("\n📌 Для перезагрузки вручную:")
        print("   1. Открой chrome://extensions/")
        print("   2. Найди 'AI Debug Companion'")
        print("   3. Нажми кнопку ↺")
        open_extensions_page()

    print("\n✨ Готово!")


if __name__ == "__main__":
    main()
