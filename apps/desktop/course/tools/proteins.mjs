import { parseCifText } from 'molstar/lib/commonjs/mol-io/reader/cif/text/parser.js';
import { jsonAt, requireValue, ToolIssue } from './web.mjs';

const uni = 'https://rest.uniprot.org/uniprotkb/';
const fields = 'accession,protein_name,organism_name,length,xref_pdb,cc_function';
const pdb = /^[1-9][A-Z0-9]{3}$/i;
const accession = /^(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})$/i;
export const isAccession = (id) => accession.test(id);
export const isPdb = (id) => pdb.test(id);
const proteinInfo = (x) => ({
  accession: x.primaryAccession,
  organism: x.organism?.scientificName,
  title:
    x.proteinDescription?.recommendedName?.fullName?.value ??
    x.proteinDescription?.submissionNames?.[0]?.fullName?.value,
  length: x.sequence?.length,
  url: 'https://www.uniprot.org/uniprotkb/' + x.primaryAccession + '/entry',
});

async function entry(read, id) {
  const r = await jsonAt(read, 'https://data.rcsb.org/rest/v1/core/entry/' + id);
  requireValue(r.rcsb_id?.toUpperCase() === id, '没有找到对应的 RCSB PDB 条目。');
  return {
    id,
    source: 'RCSB PDB',
    title: r.struct?.title,
    method: r.exptl?.[0]?.method,
    resolution: r.rcsb_entry_info?.resolution_combined?.[0] ?? null,
    url: 'https://www.rcsb.org/structure/' + id,
  };
}

export async function lookupProtein(read, query, showSequence) {
  const id = query.trim().toUpperCase();
  if (pdb.test(id)) return entry(read, id);
  if (!accession.test(id)) {
    const r = await jsonAt(
      read,
      uni +
        'search?' +
        new URLSearchParams({
          query: query.trim(),
          size: '6',
          fields: 'accession,protein_name,organism_name,length',
          format: 'json',
        }),
    );
    return { source: 'UniProt', results: (r.results ?? []).map(proteinInfo) };
  }
  const r = await jsonAt(read, uni + id + '.json?fields=' + fields + (showSequence ? ',sequence,organism_id,reviewed' : ''));
  requireValue(accession.test(r.primaryAccession), 'UniProt 未返回有效的蛋白质条目。');
  const entries = (r.uniProtKBCrossReferences ?? [])
    .filter((x) => x.database === 'PDB' && pdb.test(x.id))
    .map((x) => {
      const props = Object.fromEntries(x.properties?.map((p) => [p.key, p.value]) ?? []);
      return {
        id: x.id,
        method: props.Method,
        resolution: parseFloat(props.Resolution) || null,
        chains: props.Chains,
      };
    })
    .sort((a, b) => (a.resolution ?? Infinity) - (b.resolution ?? Infinity));
  const info = {
    source: 'UniProt',
    ...proteinInfo(r),
    ...(showSequence && { hasSequence: true, taxonId: r.organism?.taxonId,
      reviewed: r.entryType === 'UniProtKB reviewed (Swiss-Prot)' }),
    function: r.comments
      ?.find((x) => x.commentType === 'FUNCTION')
      ?.texts?.[0]?.value?.slice(0, 600),
    pdbCount: entries.length,
    entries: entries.slice(0, 24),
    truncated: entries.length > 24,
  };
  if (showSequence) {
    requireValue(r.primaryAccession === id, 'UniProt 返回的登录号与请求不一致，请核对当前主登录号。');
    const value = r.sequence?.value;
    requireValue(typeof value === 'string' && /^[A-Z]+$/.test(value) && value.length === info.length,
      'UniProt 未返回完整且长度一致的参考序列。');
    showSequence(value);
  }
  return info;
}

export async function remoteStructure(read, rawId, source, find) {
  const id = rawId.trim().toUpperCase();
  requireValue(
    pdb.test(id) || accession.test(id),
    '需要 PDB ID 或 UniProt 登录号。请先按名称查询。',
  );
  let selected = id,
    mapping;
  if (accession.test(id) && source !== 'alphafold') {
    const protein = await find(id);
    selected = protein.entries[0]?.id;
    mapping = protein.entries[0]?.chains;
    requireValue(
      selected || source !== 'rcsb',
      '该条目没有实验结构交叉引用。可另查 AlphaFold DB 预测模型。',
    );
  }
  if (source === 'alphafold' || !selected) {
    requireValue(accession.test(id), '查询 AlphaFold DB 需要 UniProt 登录号。');
    const records = await jsonAt(read, 'https://alphafold.ebi.ac.uk/api/prediction/' + id);
    const r =
      Array.isArray(records) &&
      records.find(
        (x) =>
          x.uniprotAccession === id &&
          x.cifUrl?.startsWith('https://alphafold.ebi.ac.uk/files/AF-' + id + '-F1-model_'),
      );
    requireValue(
      r &&
        /^https:\/\/alphafold\.ebi\.ac\.uk\/files\/AF-[A-Z0-9]+-F1-model_v\d+\.cif$/.test(r.cifUrl),
      '未找到可用的 AlphaFold DB 单体模型。',
    );
    return {
      id: r.entryId || 'AF-' + id + '-F1',
      accession: id,
      title: r.uniprotDescription,
      source: 'AlphaFold DB',
      method: '计算预测',
      predicted: true,
      download: r.cifUrl,
      url: 'https://alphafold.ebi.ac.uk/entry/' + id,
      filename: r.cifUrl.split('/').pop(),
    };
  }
  const meta = await entry(read, selected);
  return {
    ...meta,
    accession: accession.test(id) ? id : undefined,
    mapping,
    download: 'https://files.rcsb.org/download/' + selected + '.cif',
    filename: selected + '.cif',
  };
}

export async function indexCoordinates(text, format) {
  const chains = new Map();
  const add = (chain, number) => {
    if (!Number.isInteger(number)) return;
    if (!chains.has(chain)) chains.set(chain, new Set());
    chains.get(chain).add(number);
  };
  if (format === 'pdb') {
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('ENDMDL')) break;
      if (!line.startsWith('ATOM  ') || line.length < 54) continue;
      if (![30, 38, 46].every((i) => Number.isFinite(parseFloat(line.slice(i, i + 8))))) continue;
      add(line.slice(21, 22).trim(), parseInt(line.slice(22, 26), 10));
    }
  } else {
    requireValue(
      /^\s*data_\S*/im.test(text) && /_atom_site\./i.test(text),
      'mmCIF 缺少有效的 atom_site 坐标。',
    );
    const parsed = await parseCifText(text).run();
    const atoms = !parsed.isError && parsed.result.blocks[0]?.categories.atom_site;
    requireValue(atoms, 'mmCIF 缺少有效的 atom_site 坐标。');
    const chain = atoms.getField('auth_asym_id') ?? atoms.getField('label_asym_id');
    const seq = atoms.getField('auth_seq_id') ?? atoms.getField('label_seq_id');
    const model = atoms.getField('pdbx_PDB_model_num');
    const group = atoms.getField('group_PDB');
    const xyz = ['Cartn_x', 'Cartn_y', 'Cartn_z'].map((k) => atoms.getField(k));
    requireValue(chain && seq && xyz.every(Boolean), '缺少链、残基编号或坐标字段。');
    for (let i = 0; i < atoms.rowCount; i++) {
      if (model && model.str(i) !== model.str(0)) continue;
      if (group && group.str(i) !== 'ATOM') continue;
      if (xyz.every((col) => Number.isFinite(parseFloat(col.str(i)))))
        add(chain.str(i), parseInt(seq.str(i), 10));
    }
  }
  requireValue(chains.size && chains.size <= 4096, '没有可显示的蛋白质原子坐标，或结构过大。');
  return chains;
}

export function selectStructure(resource, args) {
  const { meta, chains, format, filename, key } = resource;
  const sites = [...new Set(args.sites ?? [])];
  const chain = args.chain?.trim() || (sites.length ? chains.keys().next().value : '');
  if (chain && !chains.has(chain))
    throw new ToolIssue('找不到该链。可用链为 ' + [...chains.keys()].slice(0, 50).join('、'));
  const missing = sites.filter((n) => !chains.get(chain)?.has(n));
  requireValue(
    !missing.length,
    '这条链缺少以下作者编号的坐标：' + missing.join('、') + '。请检查编号和缺失区域。',
  );
  const info = {
    ...meta,
    filename,
    format,
    chain,
    sites,
    chains: [...chains.keys()].slice(0, 80),
    chainCount: chains.size,
    indexedPositions: [...chains.values()].reduce((n, c) => n + c.size, 0),
  };
  return { info, view: { ...info, path: '/api/files/' + key } };
}
