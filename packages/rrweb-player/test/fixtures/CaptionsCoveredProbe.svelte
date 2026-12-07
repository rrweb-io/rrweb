<script>
  import Controller from '../../src/Controller.svelte';
  export let props;
  let captionsCovered = false;
</script>

<Controller {...props} bind:captionsCovered />
<output class="captions-covered">{captionsCovered}</output>
