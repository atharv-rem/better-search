// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import type { SearchEngineId } from "@/lib/settings";
import googleLogo from "@/assets/logos/google-search.svg";
import bingLogo from "@/assets/logos/bing.svg";
import duckDuckGoLogo from "@/assets/logos/duckduckgo.svg";
import braveLogo from "@/assets/logos/brave.svg";
import openAiLogo from "@/assets/logos/openai.svg";
import anthropicLogo from "@/assets/logos/anthropic.svg";
import perplexityLogo from "@/assets/logos/perplexity.svg";

/** Each search engine's logo, bundled: the Search settings page's engine grid
 *  and the search window's web-search menu. `mono`: drawn in black only, so
 *  it's inverted on a dark tile. */
export const ENGINE_LOGOS: Record<SearchEngineId, { src: string; mono?: boolean }> = {
  google: { src: googleLogo },
  bing: { src: bingLogo },
  duckduckgo: { src: duckDuckGoLogo },
  brave: { src: braveLogo },
  "google-ai": { src: googleLogo },
  chatgpt: { src: openAiLogo, mono: true },
  claude: { src: anthropicLogo },
  perplexity: { src: perplexityLogo },
};
