importScripts('pyodide.js');
const ready = (async () => {
  const py = await loadPyodide({ indexURL: self.location.origin + '/' });
  await py.loadPackage(['pandas']);
  py.runPython(`
import os, json, io, base64, contextlib, ast, math, datetime
import numpy as np, pandas as pd
os.mkdir('/out')
os.chdir('/out')
`);
  return py;
})();

async function prepare(py, code) {
  // Resolve dependencies from executable Python, never from the user's wording.
  py.globals.set('_script', code);
  const { plot, scipy, excel } = JSON.parse(
    py.runPython(`
_tree = ast.parse(_script, 'analysis.py')
_nodes = list(ast.walk(_tree))
_names = {n.id for n in _nodes if isinstance(n, ast.Name)}
_names.update(n.attr for n in _nodes if isinstance(n, ast.Attribute))
_names.update(n.name.split('.')[0] for n in _nodes if isinstance(n, ast.alias))
_names.update(n.module.split('.')[0] for n in _nodes if isinstance(n, ast.ImportFrom) and n.module)
json.dumps(dict(
    plot=bool(_names & {'matplotlib', 'plt', 'plot', 'hist', 'boxplot', 'plotting', 'savefig'}),
    scipy='scipy' in _names,
    excel=bool(_names & {'to_excel','read_excel','ExcelWriter','ExcelFile','xlsxwriter','openpyxl'})
))
`)
  );
  if (excel) {
    for (const name of [
      'xlsxwriter-3.2.5-py3-none-any.whl',
      'et_xmlfile-2.0.0-py3-none-any.whl',
      'openpyxl-3.1.5-py2.py3-none-any.whl',
    ]) {
      const wheel = await fetch(name);
      if (!wheel.ok) throw Error('Excel 组件不可用');
      py.unpackArchive(await wheel.arrayBuffer(), 'zip', { extractDir: '/lib/python3.12/site-packages' });
    }
  }
  if (scipy) await py.loadPackage(['scipy']);
  if (plot) {
    await py.loadPackage(['matplotlib']);
    py.runPython(`
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
matplotlib.rcParams.update({'savefig.bbox':'tight','savefig.pad_inches':0.18})
`);
  }
  py.globals.set('_plot_enabled', plot);
}
self.onmessage = async ({ data }) => {
  try {
    const py = await ready;
    await prepare(py, data.code);
    py.globals.set('_payload', JSON.stringify(data));
    const result = py.runPython(`
_p = json.loads(_payload)
def _table(s):
    return pd.DataFrame(s['rows'], columns=s['columns'])
raw = _table(_p['raw'])
def _infer(series):
    # Keep identifier columns as strings before any lossy numeric conversion.
    values = series.mask(series.str.lower().isin(['','na','n/a','nan','null']))
    present = values.dropna()
    if not len(present): return values.astype(float)
    if present.str.match(r'^[+-]?0[0-9]').any(): return series
    integer = present.str.fullmatch(r'[+-]?[0-9]+')
    for token in present[integer & (present.str.len() >= 16)]:
        if len(token) > 17 or abs(int(token)) > 2**53-1: return series
    if integer.all() and len(present)==len(series): return values.astype('int64')
    if not present.str.fullmatch(r'[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?').all():
        return series
    # CPython's decimal-to-binary parser preserves sub-1e-16 decimal notation.
    parsed = values.astype(float)
    if not np.isfinite(parsed.dropna()).all(): raise ValueError('number outside float64 range')
    return parsed

def _typed(frame):
    for k in frame:
        frame[k] = _infer(frame[k])
    return frame
raw = _typed(raw)
tables = {_p.get('primary','input'): raw}
for _name,_data in _p.get('extra',[]):
    tables[_name] = _typed(_table(_data))
frames = {k:_table(v) for k,v in _p.get('frames',{}).items()}
df = _table(_p['active']) if _p.get('active') else raw.copy()
_prev = _p.get('previous')
previous = _table(_prev) if _prev else None
_selected = None
_answer = None
def finish(message):
    global _answer
    _answer = str(message).strip()[:4000]
_shown = []
def _snapshot(frame):
    if not isinstance(frame,pd.DataFrame): raise TypeError("expected a DataFrame")
    frame = frame.copy()
    frame.columns = frame.columns.map(str)
    if not frame.columns.is_unique: raise ValueError("duplicate column labels")
    def scalar(v):
        if isinstance(v, np.generic): v = v.item()
        if v is None or v is pd.NA or v is pd.NaT: return None
        if isinstance(v, int) and abs(v)>2**53-1: return str(v)
        if isinstance(v, float) and not math.isfinite(v): return None
        if isinstance(v, (datetime.date,datetime.time)): return v.isoformat()
        if isinstance(v, (str,int,float,bool)): return v
        return str(v)
    return dict(columns=list(frame.columns), rows=[[scalar(v) for v in row] for row in frame.itertuples(index=False,name=None)])
def remember(name, frame):
    if not isinstance(name,str) or not 1 <= len(name) <= 100: raise ValueError('invalid frame name')
    frames[name] = frame.copy()
def select(frame):
    global _selected
    _selected = _snapshot(frame)
def display(frame, title='Result'):
    if isinstance(frame,pd.Series): frame=frame.to_frame()
    _shown.append(dict(title=str(title), table=_snapshot(frame)))
def chart(frame, x, y, title='Scatter', kind='scatter'):
    if kind not in ['scatter','line'] or x==y or not 0<len(frame)<=1500:
        raise ValueError('chart needs 1..1500 rows and two distinct numeric axes')
    points=frame[[x,y]].apply(pd.to_numeric)
    if not np.isfinite(points).all().all(): raise ValueError('chart needs finite coordinates')
    _shown.append(dict(title=str(title),table=_snapshot(points),kind=kind))
class _Buffer(io.StringIO):
    def write(self,s):
        return super().write(s[:max(0,8000-self.tell())])
_log = _Buffer()
with contextlib.redirect_stdout(_log):
    exec(compile(_tree, 'analysis.py', 'exec'), globals())
    if _selected is not None and not _shown: _shown.append(dict(title='当前选区',table=_selected))
    _has_png = any(f.endswith('.png') for f in os.listdir('/out'))
    for _num in (plt.get_fignums() if _plot_enabled else []):
        if not _has_png:
            plt.figure(_num).savefig(f'/out/figure-{_num}.png',dpi=144,bbox_inches='tight')
_files = []
_total = 0
for _name in sorted(os.listdir('/out')):
    _path = '/out/'+_name
    if not os.path.isfile(_path): continue
    _total += os.stat(_path).st_size
    if _total > 8*1024**2: raise ValueError("output exceeds 8 MiB")
    with open(_path,'rb') as _f:
        _files.append(dict(name=_name, data=base64.b64encode(_f.read()).decode()))
# A literal status message is not evidence for a calculation. Let the model
# read stdout and compose the answer unless the code computed its reply.
_literal_reply = any(isinstance(n,ast.Call) and isinstance(n.func,ast.Name)
                     and n.func.id=='finish' and n.args and isinstance(n.args[0],ast.Constant)
                     for n in _nodes)
if _literal_reply and not _files and not _shown:
    _answer = None
if len(frames)>16: raise ValueError('最多保存 16 张中间表')
_saved = {k:_snapshot(v) for k,v in frames.items()}
json.dumps(dict(frames=_saved,answer=_answer,stdout=_log.getvalue(),selected=_selected,tables=_shown,files=_files),allow_nan=False)
`);
    self.postMessage(result);
  } catch (err) {
    self.postMessage(JSON.stringify({ error: String(err).slice(-2400) }));
  }
};
