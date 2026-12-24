/**
 * Ref for a settings form: keeps what is on screen after saving. React resets a form once its action
 * is done, which puts selects and radio buttons back to the values from page load, so the next save
 * would undo the change. React's own onReset doesn't fire for that reset, hence the listener.
 */
export function keepValues(form: HTMLFormElement | null) {
  if (!form) return;
  const keep = (e: Event) => e.preventDefault();
  form.addEventListener("reset", keep);
  return () => form.removeEventListener("reset", keep);
}
