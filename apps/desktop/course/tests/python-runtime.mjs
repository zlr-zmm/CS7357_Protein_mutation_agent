// Run after npm run prepare:python with Playwright Chromium installed.
import { strict as assert } from 'node:assert';
import { run } from '../runtime/headless.mjs';
import { exampleFile } from '../tables.mjs';
const raw = exampleFile().table;
const first = await run({
  raw,
  code: `
import scipy, js
assert not hasattr(js, 'require')
assert not os.path.exists('/Users')
x=raw.loc[(raw.n_mutations==2)&(raw.fitness==0)]
select(x)
display(x)
x.to_excel('result.xlsx',index=False)
raw.fitness.hist()
`,
});
assert.ok(!first.error, first.error);
assert.equal(first.selected.rows.length, 3);
assert.equal(first.files.length, 2);
assert.ok(first.files.find((f) => f.name.endsWith('.xlsx')).data.startsWith('UEs'));
assert.ok(first.files.find((f) => f.name.endsWith('.png')).data.startsWith('iVBOR'));
const next = await run({
  raw,
  active: first.selected,
  code: "assert 'x' not in globals()\nprint(len(df),len(raw))",
});
assert.equal(next.stdout.trim(), '3 8733');
console.log('隔离运行、筛选、PNG、Excel、选区复用通过');

const precision = {
  columns: ['ticket', 'decimal', 'exponent', 'padded'],
  rows: [
    ['9007199254740993', '0.00000000000000001', '1e-17', '001'],
    ['9007199254740995', '0.25', '1.5', '002'],
  ],
};
const audit = await run({
  raw: precision,
  code: `
import sys
assert 'matplotlib.pyplot' not in sys.modules and 'scipy' not in sys.modules
assert df.decimal.iloc[0] == df.exponent.iloc[0] == 1e-17
print(df.padded.iloc[0])
finish('核查完毕。')
`,
});
assert.equal(audit.stdout?.trim(), '001', audit.error);
assert.equal(audit.answer, null);
const snapshot = await run({
  raw: precision,
  code: `
select(raw)
display(pd.DataFrame({'ticket':[9007199254740993]}))
finish(f'共 {len(df)} 行')
`,
});
assert.equal(snapshot.tables?.[0].table.rows[0][0], '9007199254740993', snapshot.error);
assert.equal(snapshot.answer, '共 2 行');
assert.deepEqual(snapshot.selected.rows[0], ['9007199254740993', 1e-17, 1e-17, '001']);
const restored = await run({
  raw: precision,
  active: snapshot.selected,
  code: `
assert df.equals(raw)
df.to_excel('check.xlsx',engine='openpyxl', index=False)
out=pd.read_excel('check.xlsx',engine='openpyxl',dtype={'ticket':str,'padded':str})
assert out.ticket.tolist()==df.ticket.tolist() and out.padded.tolist()==df.padded.tolist()
print(out.decimal.iloc[0])
`,
});
assert.equal(restored.stdout?.trim(), '1e-17', restored.error);
console.log('读表精度、长编号、状态回复保护、按需加载和 Excel 回读通过');

const multi = await run({
  raw: { columns: ['id', 'amount'], rows: [['001','12'],['002','30'],['003','9']] },
  primary:'orders.csv',
  extra:[['sites.tsv',{ columns:['id','city'], rows:[['001','A'],['002','B'],['004','D']] }]],
  code: `joined=tables['orders.csv'].merge(tables['sites.tsv'],on='id',validate='one_to_one')
remember('joined',joined)
select(joined)
print(joined.amount.sum())`,
});
assert.equal(multi.stdout?.trim(),'42',multi.error);
assert.deepEqual(multi.frames.joined.rows,[['001',12,'A'],['002',30,'B']]);
const continued = await run({raw:precision,frames:multi.frames,active:multi.selected,
  code:"print(len(df),frames['joined'].amount.mean())"});
assert.equal(continued.stdout?.trim(),'2 21.0',continued.error);
console.log('多表连接、前导零、命名 DataFrame 跨环境复算通过');
