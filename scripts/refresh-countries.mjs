import { readFile, writeFile } from 'node:fs/promises';
import { argv } from 'node:process';
import { URL } from 'node:url';
import { z } from 'zod';

const input = argv[2];
if (!input) throw new Error('Usage: node scripts/refresh-countries.mjs <countriesV3.1.json>');

const country = z.object({
  cca2: z.string().regex(/^[A-Z]{2}$/),
  cca3: z.string().regex(/^[A-Z]{3}$/),
  ccn3: z.union([z.string().regex(/^\d{3}$/), z.literal('')]),
  name: z.object({ common: z.string().min(1) }),
  capital: z.array(z.string().min(1)),
  region: z.string().min(1),
  population: z.int().nonnegative(),
  currencies: z.record(z.string(), z.object({ name: z.string().min(1), symbol: z.string().nullish() })),
});
const source = z.array(country).min(1).parse(JSON.parse(await readFile(input, 'utf8')));
const codes = new Set();
const countries = source.sort((a, b) => a.cca2.localeCompare(b.cca2, 'en'))
  .map(({ cca2, cca3, ccn3, name, capital, region, population, currencies }) => {
    const aliases = [cca2, cca3, ccn3].filter(Boolean);
    for (const code of aliases) {
      if (codes.has(code)) throw new Error(`Duplicate country code: ${code}`);
      codes.add(code);
    }
    return {
      codes: aliases,
      name: name.common,
      capital,
      region,
      population,
      currencies: Object.entries(currencies).map(([code, { name, symbol }]) =>
        ({ code, name, symbol: symbol ?? undefined })),
    };
  });

const output = new URL('../src/countries.json', import.meta.url);
await writeFile(output, `[\n${countries.map((record) => `  ${JSON.stringify(record)}`).join(',\n')}\n]\n`);
