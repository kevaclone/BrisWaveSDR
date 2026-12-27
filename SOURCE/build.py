import json, pathlib, shutil
root = pathlib.Path(__file__).parent
src, data, out = root/'src', root/'data', root/'dist'/'BrisWave SDR'
out.mkdir(parents=True, exist_ok=True)
import base64
worker = (src/'dsp.js').read_text('utf-8') + (src/'dab.js').read_text('utf-8') + (src/'decoders.js').read_text('utf-8') + (src/'extras.js').read_text('utf-8') + (src/'signals.js').read_text('utf-8') + \
         "const FAAD_B64 = '" + base64.b64encode((root/'aac'/'faad.wasm').read_bytes()).decode() + "';\n"
mem = [json.loads((data/f'mem_{n}.json').read_text('utf-8')) for n in ('broadcast','hf','local')]
html = (src/'index.html').read_text('utf-8')
for key, val in (('RTL', (src/'rtl.js').read_text('utf-8')), ('DSP', worker),
                 ('MEM', json.dumps(mem, ensure_ascii=False).replace('</', '<\\/')), ('ACDB', base64.b64encode((data/'aircraft.bin.gz').read_bytes()).decode()),
                 ('APP', (src/'planes.js').read_text('utf-8') + (src/'decoders.js').read_text('utf-8') + (src/'signals.js').read_text('utf-8') + (src/'app.js').read_text('utf-8') + (src/'data.js').read_text('utf-8'))):
    html = html.replace(f'/*@@{key}@@*/', val, 1)
(out/'BrisWave SDR.html').write_text(html, 'utf-8')
for f in ('Start BrisWave SDR.bat', 'Start with window (troubleshooting).bat', 'serve.ps1', 'README.txt'):
    text = (src/f).read_text('utf-8').replace('\r\n', '\n').replace('\n', '\r\n')
    (out/f).write_bytes(text.encode('utf-8'))
# licence and the source of everything compiled into the app
shutil.copy(root/'aac'/'COPYING', out/'COPYING.txt')
shutil.copytree(root/'src', out/'source'/'src', dirs_exist_ok=True)
shutil.copytree(root/'aac', out/'source'/'aac', dirs_exist_ok=True, ignore=shutil.ignore_patterns('*.wasm'))
shutil.copytree(root/'data', out/'source'/'data', dirs_exist_ok=True)
shutil.copy(root/'build.py', out/'source'/'build.py')
shutil.make_archive(str(root/'dist'/'BrisWave SDR'), 'zip', root/'dist', 'BrisWave SDR')
print('built', len(html), 'bytes;', sum(len(g['items']) for m in mem for g in m['groups']), 'memories')
