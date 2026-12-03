import axios from 'axios';
import type { RequestHandler } from 'express';
import { z } from 'zod';

const currencyCode = z.string().trim().length(3).regex(/^[a-z]{3}$/i).transform((code) => code.toUpperCase());
const conversionSchema = z.strictObject({
  amount: z.number().nonnegative(),
  from: currencyCode,
  to: currencyCode,
});
const rateSchema = z.object({
  base: z.string(),
  quote: z.string(),
  rate: z.number().positive(),
  date: z.iso.date(),
});
const requestTimeoutMs = 5000;

export const convertCurrency: RequestHandler = async (req, res) => {
  const input = conversionSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: 'Provide a nonnegative numeric amount and three-letter from and to currencies' });
    return;
  }

  const { amount, from, to } = input.data;
  const signal = AbortSignal.timeout(requestTimeoutMs);
  let data: unknown;
  try {
    const response = await axios.get<unknown>(`https://api.frankfurter.dev/v2/rate/${from}/${to}`, {
      signal,
      maxRedirects: 0,
    });
    data = response.data;
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    if (signal.aborted) {
      res.status(504).json({ error: 'Exchange rate request timed out' });
    } else if (error.response?.status === 422) {
      res.status(400).json({ error: 'Unsupported currency' });
    } else if (error.response?.status === 404) {
      res.status(422).json({ error: 'Exchange rate unavailable for this currency pair' });
    } else {
      res.status(502).json({ error: 'Exchange rate service unavailable' });
    }
    return;
  }

  const rate = rateSchema.safeParse(data);
  if (!rate.success || rate.data.base !== from || rate.data.quote !== to) {
    res.status(502).json({ error: 'Invalid response from exchange rate service' });
    return;
  }

  const convertedAmount = amount * rate.data.rate;
  if (!Number.isFinite(convertedAmount)) {
    res.status(400).json({ error: 'Converted amount is too large' });
    return;
  }
  res.json({ amount, from, to, convertedAmount, rate: rate.data.rate, date: rate.data.date });
};
