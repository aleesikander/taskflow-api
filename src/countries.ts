import type { RequestHandler } from 'express';
import { z } from 'zod';
import countries from './countries.json' with { type: 'json' };

const countryCodeSchema = z.string().trim().regex(/^(?:[a-z]{2,3}|\d{3})$/i)
  .transform((code) => code.toUpperCase());
const countriesByCode = new Map(countries.flatMap(({ codes, ...country }) =>
  codes.map((code) => [code, country] as const)));

export const getCountry: RequestHandler = (req, res) => {
  const input = countryCodeSchema.safeParse(req.params.code);
  if (!input.success) {
    res.status(400).json({ error: 'Provide an ISO alpha-2, alpha-3, or three-digit country code' });
    return;
  }

  const country = countriesByCode.get(input.data);
  if (!country) {
    res.status(404).json({ error: 'Country not found' });
    return;
  }
  res.json(country);
};
