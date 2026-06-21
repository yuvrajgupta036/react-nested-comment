// Scratch file for manually testing the JSX Safe Commenting extension.
// In the Extension Development Host, select a block below and press Ctrl + /.
// Press it again on the same selection to confirm it round-trips back exactly.

export function Demo() {
  return (
    <div>
      {/* CASE 1 (spec §5.1): select these 3 lines, Ctrl+/.
          Expect the inner {/* */} to become {/~ ~/} inside an outer {/* */}. */}
      {/* <section>
        {/~ <span>foo</span> ~/}
      </section> */}

      {/* CASE 2 (spec §5.3): a plain block comment inside JSX braces. */}
      <Button onClick={() => save(/* TODO: validate */ data)} />

      {/* CASE 3 (spec §5.4): try selecting from the MIDDLE of <main> down to the
          MIDDLE of </main>. The selection is expanded to whole lines, so the result
          is still valid — never `<ma{/* in>`-style breakage. */}
      {/* <main>
        <header></header>
      </main> */}

      {/* CASE 4: a block with no inner comments (simple wrap/unwrap). */}
      <footer>
        hello
      </footer>
    </div>
  );
}
