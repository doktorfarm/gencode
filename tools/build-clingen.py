#!/usr/bin/env python3
"""
Build data/clingen.json from the public ClinGen downloads (no key needed).
  python3 tools/build-clingen.py            # downloads and writes data/clingen.json
Sources:
  https://search.clinicalgenome.org/kb/gene-validity/download   (Gene-Disease Validity)
  https://ftp.clinicalgenome.org/ClinGen_gene_curation_list_GRCh38.tsv / _GRCh37.tsv     (gene Dosage Sensitivity)
  https://ftp.clinicalgenome.org/ClinGen_region_curation_list_GRCh38.tsv / _GRCh37.tsv   (region Dosage Sensitivity)
ClinGen data are freely available (CC0); please cite ClinGen.
"""
import csv, io, json, os, re, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data', 'clingen.json')
UA = {'User-Agent': 'GenCode-ClinGen-builder'}

def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
        return r.read().decode('utf-8', 'replace')

def score(x):
    x = (x or '').strip()
    return int(x) if re.fullmatch(r'\d+', x) else None

def loc(s):
    m = re.match(r'chr(\w+):(\d+)-(\d+)', (s or '').strip())
    return [m.group(1), int(m.group(2)), int(m.group(3))] if m else None

def tsv_rows(text):
    lines = [l for l in text.splitlines() if l.strip()]
    header = next(l for l in lines if l.startswith('#Gene Symbol') or l.startswith('#ISCA ID')).lstrip('#').split('\t')
    for l in lines:
        if l.startswith('#'):
            continue
        yield dict(zip(header, l.split('\t')))

def main():
    out = {'source': 'ClinGen (clinicalgenome.org), CC0', 'validity': {}, 'dosage': {}, 'regions': {'GRCh38': [], 'GRCh37': []}}
    # --- Gene-Disease Validity
    vtext = get('https://search.clinicalgenome.org/kb/gene-validity/download')
    m = re.search(r'FILE CREATED: (\d{4}-\d{2}-\d{2})', vtext)
    out['created'] = m.group(1) if m else None
    rows = list(csv.reader(io.StringIO(vtext)))
    hi = next(i for i, r in enumerate(rows) if r and r[0] == 'GENE SYMBOL')
    H = rows[hi]
    for r in rows[hi + 2:]:
        if len(r) < len(H) or not r[0]:
            continue
        d = dict(zip(H, r))
        url = d['ONLINE REPORT']
        out['validity'].setdefault(d['GENE SYMBOL'], []).append({
            'd': d['DISEASE LABEL'], 'mondo': d['DISEASE ID (MONDO)'], 'moi': d['MOI'], 'cls': d['CLASSIFICATION'],
            'id': url.rsplit('/', 1)[-1], 'date': d['CLASSIFICATION DATE'][:10], 'panel': d['GCEP']
        })
    # --- Dosage, genes (both assemblies for coordinates)
    for asm in ('GRCh38', 'GRCh37'):
        for d in tsv_rows(get(f'https://ftp.clinicalgenome.org/ClinGen_gene_curation_list_{asm}.tsv')):
            sym = d.get('Gene Symbol')
            if not sym:
                continue
            e = out['dosage'].setdefault(sym, {'hi': score(d['Haploinsufficiency Score']), 'ts': score(d['Triplosensitivity Score']),
                                              'date': (d.get('Date Last Evaluated') or '')[:10], 'mondo': d.get('Haploinsufficiency Disease ID') or ''})
            e['loc' + asm[-2:]] = loc(d.get('Genomic Location'))
        # --- Dosage, recurrent regions
        for d in tsv_rows(get(f'https://ftp.clinicalgenome.org/ClinGen_region_curation_list_{asm}.tsv')):
            l = loc(d.get('Genomic Location'))
            if not l:
                continue
            out['regions'][asm].append({'id': d['ISCA ID'], 'name': d['ISCA Region Name'], 'loc': l,
                                        'hi': score(d['Haploinsufficiency Score']), 'ts': score(d['Triplosensitivity Score']),
                                        'date': (d.get('Date Last Evaluated') or '')[:10]})
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as f:
        json.dump(out, f, separators=(',', ':'), ensure_ascii=False)
    print(f"{OUT}: {os.path.getsize(OUT)//1024} KB | validity genes {len(out['validity'])} | dosage genes {len(out['dosage'])} | regions {len(out['regions']['GRCh38'])}/{len(out['regions']['GRCh37'])} | created {out['created']}")

if __name__ == '__main__':
    sys.exit(main())
