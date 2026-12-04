export interface Library {
  id: string
  /** How to write it when proposing a replacement. */
  label: string
  /** npm packages that mean "this library is installed". */
  packages: string[]
  /** How it's mentioned in prose. Must be specific enough to avoid common words. */
  pattern: RegExp
  /** Libraries in the same category are alternatives to each other. */
  categories: string[]
  /** Captures the major version in "React 18", "Next.js 14"... */
  version?: RegExp
}

const w = (s: string, flags = 'i') => new RegExp(`(?<![\\w@/.-])(?:${s})(?![\\w-])`, flags)

export const LIBRARIES: Library[] = [
  // Unit test runners
  { id: 'jest', label: 'Jest', packages: ['jest'], pattern: w('jest'), categories: ['test'], version: w('jest\\s+v?(\\d{1,2})') },
  { id: 'vitest', label: 'Vitest', packages: ['vitest'], pattern: w('vitest'), categories: ['test'], version: w('vitest\\s+v?(\\d{1,2})') },
  { id: 'mocha', label: 'Mocha', packages: ['mocha'], pattern: w('mocha'), categories: ['test'] },
  { id: 'jasmine', label: 'Jasmine', packages: ['jasmine', 'jasmine-core'], pattern: w('jasmine'), categories: ['test'] },
  // E2E
  { id: 'cypress', label: 'Cypress', packages: ['cypress'], pattern: w('cypress'), categories: ['e2e'] },
  { id: 'playwright', label: 'Playwright', packages: ['@playwright/test', 'playwright', 'playwright-core'], pattern: w('playwright'), categories: ['e2e'] },
  // Component testing
  { id: 'enzyme', label: 'Enzyme', packages: ['enzyme'], pattern: w('enzyme'), categories: ['component-test'] },
  { id: 'testing-library', label: 'Testing Library', packages: ['@testing-library/react', '@testing-library/vue', '@testing-library/svelte', '@testing-library/dom'], pattern: w('(?:react |vue |svelte )?testing library|@testing-library\\/\\w+|RTL', 'i'), categories: ['component-test'] },
  // Bundlers
  { id: 'webpack', label: 'webpack', packages: ['webpack'], pattern: w('webpack'), categories: ['bundler'], version: w('webpack\\s+v?(\\d{1,2})') },
  { id: 'vite', label: 'Vite', packages: ['vite'], pattern: w('vite'), categories: ['bundler'], version: w('vite\\s+v?(\\d{1,2})') },
  { id: 'parcel', label: 'Parcel', packages: ['parcel'], pattern: w('parcel'), categories: ['bundler'] },
  // State
  { id: 'redux', label: 'Redux', packages: ['redux', '@reduxjs/toolkit', 'react-redux'], pattern: w('redux(?: toolkit)?|RTK', 'i'), categories: ['state'] },
  { id: 'zustand', label: 'Zustand', packages: ['zustand'], pattern: w('zustand'), categories: ['state'] },
  { id: 'mobx', label: 'MobX', packages: ['mobx'], pattern: w('mobx'), categories: ['state'] },
  { id: 'jotai', label: 'Jotai', packages: ['jotai'], pattern: w('jotai'), categories: ['state'] },
  { id: 'recoil', label: 'Recoil', packages: ['recoil'], pattern: w('Recoil', ''), categories: ['state'] },
  { id: 'pinia', label: 'Pinia', packages: ['pinia'], pattern: w('pinia'), categories: ['vue-state'] },
  { id: 'vuex', label: 'Vuex', packages: ['vuex'], pattern: w('vuex'), categories: ['vue-state'] },
  // Data fetching
  { id: 'axios', label: 'axios', packages: ['axios'], pattern: w('axios'), categories: ['http'] },
  { id: 'ky', label: 'ky', packages: ['ky'], pattern: w('`ky`|ky library', 'i'), categories: ['http'] },
  { id: 'react-query', label: 'TanStack Query', packages: ['@tanstack/react-query', 'react-query', '@tanstack/vue-query'], pattern: w('(?:tanstack|react) query', 'i'), categories: ['server-state'] },
  { id: 'swr', label: 'SWR', packages: ['swr'], pattern: w('SWR', ''), categories: ['server-state'] },
  // ORMs
  { id: 'prisma', label: 'Prisma', packages: ['prisma', '@prisma/client'], pattern: w('prisma'), categories: ['orm'] },
  { id: 'drizzle', label: 'Drizzle', packages: ['drizzle-orm'], pattern: w('drizzle(?: orm)?'), categories: ['orm'] },
  { id: 'typeorm', label: 'TypeORM', packages: ['typeorm'], pattern: w('typeorm'), categories: ['orm'] },
  { id: 'sequelize', label: 'Sequelize', packages: ['sequelize'], pattern: w('sequelize'), categories: ['orm'] },
  { id: 'mongoose', label: 'Mongoose', packages: ['mongoose'], pattern: w('mongoose'), categories: ['orm'] },
  { id: 'kysely', label: 'Kysely', packages: ['kysely'], pattern: w('kysely'), categories: ['orm'] },
  // Lint / format
  { id: 'eslint', label: 'ESLint', packages: ['eslint'], pattern: w('eslint'), categories: ['linter'], version: w('eslint\\s+v?(\\d{1,2})') },
  { id: 'biome', label: 'Biome', packages: ['@biomejs/biome'], pattern: w('biome(?:js)?'), categories: ['linter', 'formatter'] },
  { id: 'oxlint', label: 'oxlint', packages: ['oxlint'], pattern: w('oxlint'), categories: ['linter'] },
  { id: 'prettier', label: 'Prettier', packages: ['prettier'], pattern: w('prettier'), categories: ['formatter'] },
  // Styling
  { id: 'tailwind', label: 'Tailwind CSS', packages: ['tailwindcss'], pattern: w('tailwind(?: ?css)?'), categories: ['css'], version: w('tailwind(?: ?css)?\\s+v?(\\d{1,2})') },
  { id: 'styled-components', label: 'styled-components', packages: ['styled-components'], pattern: w('styled[- ]components'), categories: ['css'] },
  { id: 'emotion', label: 'Emotion', packages: ['@emotion/react', '@emotion/styled'], pattern: w('emotion(?:js)?|@emotion\\/\\w+'), categories: ['css'] },
  // Dates
  { id: 'moment', label: 'Moment.js', packages: ['moment'], pattern: w('moment\\.js|momentjs|`moment`'), categories: ['dates'] },
  { id: 'dayjs', label: 'Day.js', packages: ['dayjs'], pattern: w('day\\.js|dayjs'), categories: ['dates'] },
  { id: 'date-fns', label: 'date-fns', packages: ['date-fns'], pattern: w('date-fns'), categories: ['dates'] },
  { id: 'luxon', label: 'Luxon', packages: ['luxon'], pattern: w('luxon'), categories: ['dates'] },
  // Validation
  { id: 'zod', label: 'Zod', packages: ['zod'], pattern: w('zod'), categories: ['validation'] },
  { id: 'yup', label: 'Yup', packages: ['yup'], pattern: w('Yup', ''), categories: ['validation'] },
  { id: 'joi', label: 'Joi', packages: ['joi'], pattern: w('Joi', ''), categories: ['validation'] },
  { id: 'valibot', label: 'Valibot', packages: ['valibot'], pattern: w('valibot'), categories: ['validation'] },
  // Frameworks (versions only: no alternatives, too many valid combinations)
  { id: 'react', label: 'React', packages: ['react'], pattern: w('React', ''), categories: [], version: w('React\\s+v?(\\d{1,2})', '') },
  { id: 'next', label: 'Next.js', packages: ['next'], pattern: w('next\\.?js'), categories: [], version: w('next\\.?js\\s+v?(\\d{1,2})') },
  { id: 'vue', label: 'Vue', packages: ['vue'], pattern: w('Vue', ''), categories: [], version: w('Vue(?:\\.js)?\\s+v?(\\d{1,2})', '') },
  { id: 'angular', label: 'Angular', packages: ['@angular/core'], pattern: w('Angular', ''), categories: [], version: w('Angular\\s+v?(\\d{1,2})', '') },
  { id: 'svelte', label: 'Svelte', packages: ['svelte'], pattern: w('Svelte', ''), categories: [], version: w('Svelte\\s+v?(\\d{1,2})', '') },
  { id: 'express', label: 'Express', packages: ['express'], pattern: w('Express', ''), categories: [], version: w('Express\\s+v?(\\d{1,2})', '') },
  { id: 'typescript', label: 'TypeScript', packages: ['typescript'], pattern: w('typescript'), categories: [], version: w('typescript\\s+v?(\\d{1,2})') },
]

/** Major version of an npm range like "^19.1.0", "~5", ">=18 <20", "workspace:^3". */
export function majorOf(range: string): number | undefined {
  if (/^(?:link|file|git|github|http|https|portal):/.test(range) || /^(?:\*|latest|next|x)$/i.test(range.trim())) return undefined
  const m = /(\d+)/.exec(range.replace(/^(?:workspace|npm:[^@]+@)/, ''))
  return m ? Number(m[1]) : undefined
}

/**
 * Sentences that talk about not using / migrating away from something
 * ("no uses Jest", "we migrated from webpack", "instead of moment").
 */
export const NEGATION =
  /(?<![\w])(?:no|not|don't|do not|never|avoid\w*|instead of|rather than|deprecated|legacy|migrat\w*|replac\w*|remov\w*|drop\w*|formerly|used to|nunca|evit\w*|en lugar de|en vez de|sin usar|antiguo|antigua|obsolet\w*|reemplaz\w*|sustitu\w*|quit\w*|elimin\w*|dej\w* de|compatible)(?![\w])/i
