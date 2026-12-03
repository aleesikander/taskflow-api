import type { RequestHandler } from 'express';
import { z } from 'zod';

const repositoryParams = z.object({
  owner: z.string().min(1).max(39).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i)
    .refine((owner) => !/\s/.test(owner)),
  repo: z.string().min(1).max(100)
    .refine((repo) => !/[^a-z0-9._-]/i.test(repo) && repo !== '.' && repo !== '..'),
});

const githubRepository = z.object({
  name: z.string().min(1),
  description: z.string().nullable(),
  language: z.string().nullable(),
  stargazers_count: z.int().nonnegative(),
  forks_count: z.int().nonnegative(),
  open_issues_count: z.int().nonnegative(),
  default_branch: z.string().min(1),
  updated_at: z.iso.datetime(),
});

export const getGithubRepository: RequestHandler = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const params = repositoryParams.safeParse(req.params);
  if (!params.success) {
    return res.status(400).json({ error: 'Invalid GitHub owner or repository name' });
  }

  const { owner, repo } = params.data;
  const signal = AbortSignal.timeout(5000);
  try {
    const upstream = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
        'Cache-Control': 'no-cache',
      },
      signal,
    });

    if (upstream.status === 403 || upstream.status === 429) {
      const retryAfter = upstream.headers.get('retry-after');
      const exhausted = upstream.headers.get('x-ratelimit-remaining') === '0';
      let rateLimited = upstream.status === 429 || retryAfter !== null || exhausted;
      if (rateLimited) {
        await upstream.body?.cancel();
      } else {
        const body = z.object({ message: z.string() }).safeParse(await upstream.json());
        rateLimited = body.success && /rate limit/i.test(body.data.message);
      }

      if (rateLimited) {
        const reset = upstream.headers.get('x-ratelimit-reset');
        if (retryAfter !== null) {
          res.set('Retry-After', retryAfter);
        } else if (exhausted && reset && /^\d{1,12}$/.test(reset)) {
          res.set('Retry-After', String(Math.max(0, Math.ceil(Number(reset) - Date.now() / 1000))));
        } else {
          res.set('Retry-After', '60');
        }
        return res.status(429).json({ error: 'GitHub API rate limit exceeded' });
      }
      return res.status(502).json({ error: 'GitHub API request failed' });
    }

    if (!upstream.ok) {
      await upstream.body?.cancel();
      return upstream.status === 404
        ? res.status(404).json({ error: 'GitHub repository not found' })
        : res.status(502).json({ error: 'GitHub API request failed' });
    }

    const result = githubRepository.safeParse(await upstream.json());
    if (!result.success) {
      return res.status(502).json({ error: 'Invalid response from GitHub API' });
    }
    const data = result.data;
    return res.json({
      name: data.name,
      description: data.description,
      language: data.language,
      starCount: data.stargazers_count,
      forkCount: data.forks_count,
      openIssueCount: data.open_issues_count,
      defaultBranch: data.default_branch,
      updatedAt: data.updated_at,
    });
  } catch {
    if (signal.aborted) {
      return res.status(504).json({ error: 'GitHub API request timed out' });
    }
    return res.status(502).json({ error: 'GitHub API request failed' });
  }
};
