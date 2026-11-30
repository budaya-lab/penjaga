<script lang="ts">
  import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
  import * as Alert from '$lib/components/ui/alert/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import type { PortalResult } from '$lib/portal.ts';

  let { result }: { result: Extract<PortalResult, { status: 'submitted' }> } = $props();
  const id = $props.id();
  let prNumber = $derived(result.url.split('/').at(-1));
</script>

<Alert.Root role="status" aria-live="polite" aria-atomic="true" aria-labelledby={`${id}-title`}>
  <CircleCheckIcon aria-hidden="true" />
  <Alert.Title><h3 id={`${id}-title`}>Successfully submitted portal PR #{prNumber}</h3></Alert.Title>
  <Alert.Description>
    <p>{result.message} New catalogue entries remain drafts.</p>
    <Button href={result.url} target="_blank" rel="noopener noreferrer">Review PR #{prNumber} on GitHub</Button>
  </Alert.Description>
</Alert.Root>
