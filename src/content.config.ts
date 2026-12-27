import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const screenshotSchema = z.object({
  src: z.url(),
  alt: z.string(),
  caption: z.string().optional(),
});

const linkSchema = z.object({
  label: z.string(),
  href: z.url(),
});

const projects = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/projects' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    order: z.number(),
    bodyType: z.enum(['nebula', 'ringed-planet', 'star-system']),
    repo: z.url(),
    fork: z.boolean().default(false),
    stack: z.array(z.string()),
    problem: z.string(),
    built: z.string(),
    learned: z.string(),
    screenshots: z.array(screenshotSchema).default([]),
    links: z.array(linkSchema).default([]),
  }),
});

export const collections = { projects };
