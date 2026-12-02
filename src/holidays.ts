import axios from 'axios';
import { Router } from 'express';
import { z } from 'zod';

const timeoutMs = 5_000;
const holidayQuery = z.object({
  countryCode: z.string().regex(/^[a-zA-Z]{2}$/).transform((code) => code.toUpperCase()),
  year: z.string().regex(/^[1-9][0-9]{3}$/).transform(Number),
});
const holidaysResponse = z.array(z.object({
  date: z.iso.date(),
  localName: z.string(),
  name: z.string(),
  global: z.boolean(),
  counties: z.array(z.string()).nullable(),
  types: z.array(z.string()),
}));

export const holidaysRouter = Router();

holidaysRouter.get('/', async (req, res) => {
  const query = holidayQuery.safeParse(req.query);
  if (!query.success) {
    return res.status(400).json({ error: 'Provide a two-letter countryCode and a four-digit year' });
  }

  const { countryCode, year } = query.data;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const { data } = await axios.get<unknown>(
      `https://date.nager.at/api/v3/PublicHolidays/${year}/${countryCode}`,
      { timeout: timeoutMs, signal, maxRedirects: 0, maxContentLength: 1024 * 1024 },
    );
    const holidays = holidaysResponse.safeParse(data);
    if (!holidays.success) {
      return res.status(502).json({ error: 'Invalid response from holiday provider' });
    }
    return res.json({
      countryCode,
      year,
      holidays: holidays.data.filter(({ types }) => types.includes('Public')),
    });
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    if (signal.aborted || error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return res.status(504).json({ error: 'Holiday provider timed out' });
    }
    if (error.response?.status === 400) {
      return res.status(400).json({ error: 'Year is not supported by the holiday provider' });
    }
    if (error.response?.status === 404) {
      return res.status(404).json({ error: 'Holiday data not found for this country and year' });
    }
    return res.status(502).json({ error: 'Holiday provider request failed' });
  }
});
