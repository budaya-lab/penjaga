<script lang="ts">
  import type { GithubDataset } from '$lib/github-datasets.ts';
  import { Badge } from '$lib/components/ui/badge/index.js';
  let { dataset }: { dataset: GithubDataset } = $props();
  const labels = { valid: 'Metadata checks passed', issues: 'Metadata issues', missing: 'No datapackage.json', unavailable: 'Metadata unavailable', 'no-main': 'No main branch' };
</script>

<div class="form-ui flex flex-wrap gap-2">
  <Badge variant="outline">{dataset.private ? 'Private' : 'Public'}</Badge>
  {#if dataset.archived}<Badge variant="secondary">Archived</Badge>{/if}
  <Badge variant={dataset.status === 'valid' ? 'secondary' : 'outline'}>{labels[dataset.status]}</Badge>
  <Badge variant="outline">{dataset.localNames.length ? 'Available locally' : dataset.localError ? 'Local availability unknown' : 'Remote only'}</Badge>
</div>
