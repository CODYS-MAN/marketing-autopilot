"use client";
import { type ComponentProps, type ReactNode, useId } from "react";
import { useFormStatus } from "react-dom";
import { Spinner } from "./spinner";

/** Form field that tells the buttons of one form which of them was clicked. */
const SUBMITTER = "__submitter";

type Props = Omit<ComponentProps<"button">, "type" | "name" | "value"> & {
  /** Text to show while the action runs, e.g. "Saving…". Defaults to the normal label. */
  pendingText?: ReactNode;
};

/**
 * Submit button for forms with a (server) action. While the action runs, every button of the form
 * is disabled and the one that was clicked shows a spinning wheel.
 *
 * In a form with several buttons, give every button its own `formAction` (the main one included):
 * React leaves a button with a function `formAction` out of the form data, so those buttons are
 * told apart by the action that is running.
 */
export function SubmitButton({ children, pendingText, className = "btn", disabled, ...rest }: Props) {
  const { pending, data, action } = useFormStatus();
  const id = useId();
  const submitter = data?.get(SUBMITTER);
  const mine =
    pending &&
    (rest.formAction !== undefined
      ? action === rest.formAction
      : // Submitted some other way (no button in the data): the form's only button spins.
        submitter === id || submitter == null);
  return (
    // A button with its own `formAction` gets its name and value from React; setting them too breaks hydration.
    <button {...rest} type="submit" {...(rest.formAction === undefined && { name: SUBMITTER, value: id })} disabled={disabled || pending} aria-busy={mine || undefined} className={className}>
      {mine && <Spinner />}
      {mine && pendingText ? pendingText : children}
    </button>
  );
}
