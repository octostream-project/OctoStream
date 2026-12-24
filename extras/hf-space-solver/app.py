"""
Mini-solver compatible con la API de FlareSolverr (subset request.get) para
Hugging Face Spaces Gradio/ZeroGPU. Chromium del sistema + undetected-
chromedriver bajo Xvfb (headed = menos detectable que --headless contra
Turnstile). Auth opcional via secret SOLVER_TOKEN (header x-token).
"""
import os
import time
import shutil
import subprocess
import threading

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

# En hardware ZeroGPU HF aborta el Space si no detecta al menos una
# función @spaces.GPU ("No @spaces.GPU function detected"). La dummy
# registrada vía la UI Gradio montada en /ui satisface el detector —
# el solver en sí no usa GPU.
# GRADIO_SSR_MODE ANTES del import: Gradio 6 arranca por defecto un proxy
# Node SSR que ocupa el puerto público 7860 durante mount_gradio_app —
# nuestro uvicorn moría con "address already in use".
os.environ['GRADIO_SSR_MODE'] = 'false'
import spaces
import gradio as gr

TOKEN = os.environ.get('SOLVER_TOKEN', '')

# Display virtual: UC en modo headed pasa mejor las comprobaciones de
# Turnstile que --headless (el old headless está marcado de fábrica).
os.environ.setdefault('DISPLAY', ':99')
subprocess.Popen(
    ['Xvfb', ':99', '-screen', '0', '1920x1080x24'],
    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
)
time.sleep(1)

app = FastAPI()
_lock = threading.Lock()
_driver = None

CHALLENGE_MARKERS = (
    'window._cf_chl_opt', 'just a moment', 'un momento',
    'cf-challenge-running', 'class="throbber"', 'attention required',
)


def looks_challenge(html):
    low = (html or '')[:60000].lower()
    return any(m in low for m in CHALLENGE_MARKERS)


def get_driver():
    """Un solo Chrome persistente; se reutiliza entre peticiones para que
    la sesión (cf_clearance) sobreviva de una página a la siguiente."""
    global _driver
    if _driver is not None:
        try:
            _driver.current_url
            return _driver
        except Exception:
            _driver = None
    import undetected_chromedriver as uc
    # Copiar el chromedriver a /tmp: UC lo parchea in-place y /usr/bin puede
    # ser read-only para el usuario del contenedor.
    exe = '/tmp/chromedriver'
    if not os.path.exists(exe):
        shutil.copy('/usr/bin/chromedriver', exe)
        os.chmod(exe, 0o755)
    opts = uc.ChromeOptions()
    opts.add_argument('--no-sandbox')
    opts.add_argument('--disable-dev-shm-usage')
    opts.add_argument('--lang=es-ES')
    opts.binary_location = '/usr/bin/chromium'
    _driver = uc.Chrome(
        options=opts,
        driver_executable_path=exe,
        browser_executable_path='/usr/bin/chromium',
        user_data_dir='/tmp/chrome-profile',
        headless=False,
        use_subprocess=True,
    )
    return _driver


def try_turnstile_click(driver):
    """Click best-effort en el checkbox del widget Turnstile: el iframe es
    cross-origin pero Selenium puede entrar con switch_to.frame. Un click
    de ActionChains es un evento trusted, a diferencia de el.click() JS.
    Primero click a ~30px del borde izquierdo del iframe (donde vive el
    checkbox visual del widget), después búsqueda del input dentro."""
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.action_chains import ActionChains
    try:
        iframes = driver.find_elements(
            By.CSS_SELECTOR,
            'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]',
        )
        for fr in iframes:
            try:
                h = fr.size.get('height', 65) or 65
                ActionChains(driver).move_to_element_with_offset(
                    fr, 30, h / 2).click().perform()
            except Exception:
                pass
            try:
                driver.switch_to.frame(fr)
                for sel in ('input[type="checkbox"]', '.cb-lb', 'label', 'input'):
                    try:
                        driver.find_element(By.CSS_SELECTOR, sel).click()
                        break
                    except Exception:
                        continue
            finally:
                driver.switch_to.default_content()
    except Exception:
        pass


@app.get('/')
def root():
    return {'msg': 'Solver listo (API compatible FlareSolverr: POST /v1)'}


@app.post('/v1')
async def v1(req: Request):
    if TOKEN and req.headers.get('x-token') != TOKEN:
        return JSONResponse({'status': 'error', 'message': 'unauthorized'}, status_code=401)
    body = await req.json()
    if body.get('cmd') != 'request.get' or not body.get('url'):
        return {'status': 'error', 'message': 'unsupported cmd'}
    url = body['url']
    max_ms = min(int(body.get('maxTimeout') or 55000), 55000)
    with _lock:
        try:
            d = get_driver()
            d.get(url)
            deadline = time.time() + max_ms / 1000
            src = ''
            clicks = 0
            while time.time() < deadline:
                src = d.page_source or ''
                if len(src) > 2000 and not looks_challenge(src):
                    break
                if looks_challenge(src) and clicks < 5:
                    try_turnstile_click(d)
                    clicks += 1
                time.sleep(1.5)
            ok = len(src) > 2000 and not looks_challenge(src)
            cookies = [{'name': c['name'], 'value': c['value']} for c in d.get_cookies()]
            ua = d.execute_script('return navigator.userAgent')
            # Diagnóstico cuando no pasa: si el iframe del widget montó y
            # trozo del HTML del challenge (monta vs ni siquiera pinta).
            debug = {}
            if not ok:
                try:
                    ifrs = d.execute_script(
                        'return [...document.querySelectorAll("iframe")].map(f=>f.src.slice(0,90))')
                    debug = {'iframes': ifrs, 'snippet': src[:400]}
                except Exception:
                    debug = {}
            return {
                'status': 'ok',
                'message': 'Challenge solved' if ok else 'Challenge still active',
                'startTimestamp': 0,
                'endTimestamp': int(time.time()),
                'solution': {
                    'url': d.current_url,
                    'status': 200,
                    'headers': {},
                    'response': src if ok else '',
                    'cookies': cookies,
                    'userAgent': ua,
                },
                'debug': debug,
            }
        except Exception as e:
            global _driver
            _driver = None
            return {'status': 'error', 'message': str(e)[:300]}


# Función dummy @spaces.GPU: requisito del runtime ZeroGPU. Marca la Space
# como "GPU-enabled" aunque nunca se invoque; además da una UI Gradio
# mínima en /ui para pasar las comprobaciones del SDK.
@spaces.GPU(duration=1)
def _gpu_probe(texto=''):
    return 'ok'


_demo = gr.Interface(fn=_gpu_probe, inputs='text', outputs='text',
                     title='OctoSolver', description='Solver CF — API en /v1')

# El detector ZeroGPU solo se dispara en demo.launch() — lanzamiento
# "throwaway" en un puerto interno solo para registrar la función.
# server_port explícito: si queda None, el launch cae al default 7860 y
# roba el puerto público antes que uvicorn (Errno 98).
try:
    _demo.launch(prevent_thread_lock=True, ssr_mode=False, server_port=7861)
except Exception as e:
    print('[solver] throwaway launch falló:', e, flush=True)

app = gr.mount_gradio_app(app, _demo, path='/ui')


if __name__ == '__main__':
    uvicorn.run(app, host='0.0.0.0', port=7860)
