import axios from 'axios';
import type { RequestHandler } from 'express';
import { z } from 'zod';

const countryCodeSchema = z.string().trim().regex(/^(?:[a-z]{2,3}|\d{3})$/i)
  .transform((code) => code.toUpperCase());
const countrySchema = z.object({
  codes: z.object({
    alpha_2: z.string().nullish(),
    alpha_3: z.string().nullish(),
    ccn3: z.string().nullish(),
  }),
  names: z.object({ common: z.string().min(1) }),
  capitals: z.array(z.object({ name: z.string().min(1) })).nullish(),
  region: z.string().min(1),
  population: z.int().nonnegative(),
  currencies: z.array(z.object({
    code: z.string().min(1),
    name: z.string().min(1),
    symbol: z.string().nullish(),
  })).nullish(),
});
const responseSchema = z.object({ data: z.object({ objects: z.array(countrySchema).max(1) }) });
const timeoutMs = 5000;

export const getCountry: RequestHandler = async (req, res) => {
  const input = countryCodeSchema.safeParse(req.params.code);
  if (!input.success) {
    res.status(400).json({ error: 'Provide an ISO alpha-2, alpha-3, or three-digit country code' });
    return;
  }

  const apiKey = process.env.REST_COUNTRIES_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({ error: 'Country lookup is not configured' });
    return;
  }

  const code = input.data;
  const field = /\d/.test(code) ? 'ccn3' : code.length === 2 ? 'alpha_2' : 'alpha_3';
  const signal = AbortSignal.timeout(timeoutMs);
  let data: unknown;
  try {
    const response = await axios.get<unknown>(`https://api.restcountries.com/countries/v5/codes.${field}/${code}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      params: { response_fields: 'codes.alpha_2,codes.alpha_3,codes.ccn3,names.common,capitals,region,population,currencies' },
      signal,
      maxRedirects: 0,
    });
    data = response.data;
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    if (signal.aborted) {
      res.status(504).json({ error: 'Country lookup timed out' });
    } else if (error.response?.status === 404) {
      res.status(404).json({ error: 'Country not found' });
    } else {
      res.status(502).json({ error: 'Country data service unavailable' });
    }
    return;
  }

  const result = responseSchema.safeParse(data);
  if (!result.success) {
    res.status(502).json({ error: 'Invalid response from country data service' });
    return;
  }
  const [country] = result.data.data.objects;
  if (!country) {
    res.status(404).json({ error: 'Country not found' });
    return;
  }
  if (country.codes[field] !== code) {
    res.status(502).json({ error: 'Invalid response from country data service' });
    return;
  }

  res.json({
    name: country.names.common,
    capital: country.capitals?.map(({ name }) => name) ?? [],
    region: country.region,
    population: country.population,
    currencies: country.currencies ?? [],
  });
};
