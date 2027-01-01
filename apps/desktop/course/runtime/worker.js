importScripts('pyodide.js');
const ready = (async () => {
  const py = await loadPyodide({ indexURL: self.location.origin + '/' });
  await py.loadPackage(['pandas']);
  py.runPython(`
import os, json, io, base64, contextlib, ast, math, datetime, re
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
# Mark the literal call site, not the script. Only the last finish that
# actually runs decides whether a reply contains a computed result.
for _call in _nodes:
    if not (
        isinstance(_call, ast.Call)
        and isinstance(_call.func, ast.Name)
        and _call.func.id == 'finish'
    ):
        continue
    _message = (
        _call.args[0]
        if _call.args
        else next((k.value for k in _call.keywords if k.arg == 'message'), None)
    )
    if isinstance(_message, ast.Constant):
        _call.keywords.append(ast.keyword(arg='_literal', value=ast.Constant(value=True)))
ast.fix_missing_locations(_tree)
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
# JSON round-trips through JavaScript lose the decimal point of whole-valued
# floats. Keep float dtypes with the table so later arithmetic cannot silently
# become integer arithmetic. Older snapshots have no such metadata.
_float_types = {'float16', 'float32', 'float64', 'Float32', 'Float64'}
_int_types = {prefix + str(n) for prefix in ('int', 'uint', 'Int', 'UInt') for n in (8, 16, 32, 64)}
_date_types = {
    'datetime64[' + unit + zone + ']' for unit in ('s', 'ms', 'us', 'ns') for zone in ('', ', UTC')
}
_value_types = _int_types | _date_types | {'boolean', 'bool', 'string'}


def _typed(values, kind):
    # Rebuild integers from their decimal text without passing through float64.
    if kind in _int_types:
        values = [None if pd.isna(x) else int(x) for x in values]
        return pd.Series(values, dtype='object').astype(kind).array
    if kind in _date_types:
        return pd.to_datetime(list(values), format='mixed', utc=', UTC' in kind).astype(kind)
    if kind in _float_types or kind in _value_types:
        return pd.array(values, dtype=kind)
    return values


def _table(s):
    frame = pd.DataFrame(s['rows'], columns=s['columns'])
    for col, kind in {**s.get('floatDtypes', {}), **s.get('valueDtypes', {})}.items():
        if col in frame:
            frame[col] = _typed(frame[col], kind)
    if 'indexMeta' in s:
        meta = s['indexMeta']
        axes = [_typed(col, kind) for col, kind in zip(meta['values'], meta['dtypes'])]
        frame.index = (
            pd.Index(axes[0], name=meta['names'][0])
            if len(axes) == 1
            else pd.MultiIndex.from_arrays(axes, names=meta['names'])
        )
    return frame


raw = _table(_p['raw'])
_number_token = r'[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?'


def _infer(series, is_key):
    # Match offline missing-value rules, keeping every nonmissing label verbatim.
    trimmed = series.str.strip()
    missing = trimmed.str.lower().isin(['', 'na', 'n/a', 'nan', 'null'])
    text = series.mask(missing)
    values = text if is_key else trimmed.mask(missing)
    present = values.dropna()
    if not len(present):
        return values.astype(float)
    if present.str.match(r'^[+-]?0[0-9]').any():
        return text
    integer = present.str.fullmatch(r'[+-]?[0-9]+')
    if is_key and (not integer.all() or present.str.match(r'^(?:[+]|-0$)').any()):
        return text
    for token in present[integer & (present.str.len() >= 16)]:
        if len(token) > 17 or abs(int(token)) > 2**53 - 1:
            return text
    if integer.all() and len(present) == len(series):
        return values.astype('int64')
    if not present.str.fullmatch(_number_token).all():
        return text
    # CPython's decimal-to-binary parser preserves sub-1e-16 decimal notation.
    parsed = values.astype(float)
    if not np.isfinite(parsed.dropna()).all(): raise ValueError('number outside float64 range')
    return parsed


tables = {_p.get('primary', 'input'): raw}
for _name, _data in _p.get('extra', []):
    tables[_name] = _table(_data)


# Preserve exact key spellings (1E3 vs 1000, 1.0 vs 1) on both sides of a
# join. Ordinary integer keys and numeric measurements keep normal inference.
def _type_inputs(inputs):
    key_names = {
        'id',
        '#id',
        'code',
        'key',
        'sku',
        '学号',
        '工号',
        '单号',
        '订单号',
        '货号',
        '序列号',
    }
    keys = {}
    for frame in inputs:
        for k in frame:
            clean = k.strip()
            name = clean.casefold()
            if (
                name in key_names
                or name.endswith(('编号', '编码', '代码', '标识', '主键'))
                or re.search(r'(?:^|[_ .#-]|[一-龥])(?:id|code|key|sku)$', name)
                or re.search(r'[a-z0-9](?:ID|Id|Code|Key|SKU)$', clean)
            ):
                keys.setdefault(name, []).append((frame, k, _infer(frame[k], True)))
            else:
                frame[k] = _infer(frame[k], False)
    for group in keys.values():
        # One textual key requires original spellings on every side of a join.
        # Preserve missing values already recognized in numeric key columns.
        as_text = any(not pd.api.types.is_numeric_dtype(col) for _, _, col in group)
        for frame, k, col in group:
            frame[k] = frame[k].mask(col.isna()) if as_text else col


_type_inputs(tables.values())
frames = {k: _table(v) for k, v in _p.get('frames', {}).items()}
df = (
    _table(_p['active'])
    if _p.get('active')
    else (raw.iloc[_p['inputRows']].copy() if 'inputRows' in _p else raw.copy())
)
_prev = _p.get('previous')
previous = _table(_prev) if _prev else None
_selected = None
_answer = None
_literal_reply = False


def finish(message, *, _literal=False):
    global _answer, _literal_reply
    _literal_reply = _literal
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

    table = dict(
        columns=list(frame.columns),
        rows=[[scalar(v) for v in row] for row in frame.itertuples(index=False, name=None)],
    )
    floats = {k: str(dtype) for k, dtype in frame.dtypes.items() if str(dtype) in _float_types}
    if floats:
        table['floatDtypes'] = floats
    typed = {k: str(dtype) for k, dtype in frame.dtypes.items() if str(dtype) in _value_types}
    if typed:
        table['valueDtypes'] = typed
    idx = frame.index
    if not (
        isinstance(idx, pd.RangeIndex) and idx.name is None and idx.start == 0 and idx.step == 1
    ):
        levels = [idx.get_level_values(i) for i in range(idx.nlevels)]
        table['indexMeta'] = dict(
            names=[None if n is None else str(n) for n in idx.names],
            values=[[scalar(x) for x in level] for level in levels],
            dtypes=[str(level.dtype) for level in levels],
        )
    return table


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
