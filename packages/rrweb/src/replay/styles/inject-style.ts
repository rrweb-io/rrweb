const rules: (blockClass: string) => string[] = (blockClass: string) => [
  `.${blockClass} { background: currentColor }`,
  'noscript { display: none !important; }',
  // Mobile text inflation can change the recorded layout. Later unlayered html rules can override this declaration. Normal declarations inside a cascade layer have lower priority.
  'html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }',
];

export default rules;
