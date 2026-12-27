import { createUniqueId, JSX, Show, splitProps } from "solid-js";
import "./Field.css";

type TextFieldProps = {
  label: JSX.Element;
  error?: string;
  help?: JSX.Element;
  id?: string;
  variant?: "default" | "access";
} & JSX.InputHTMLAttributes<HTMLInputElement>;

export function TextField(props: TextFieldProps) {
  const [local, rest] = splitProps(props, ["label", "error", "id", "help", "variant", "ref"]);
  const id = createUniqueId();

  return (
    <>
      <label class="ui-field" classList={{ "ui-field--access": local.variant === "access" }}>
        <span class="ui-field__label">{local.label}</span>
        <input
          class="ui-field__input"
          classList={{ "ui-field__input--error": Boolean(local.error) }}
          type="text"
          ref={local.ref}
          id={local.id ?? id}
          aria-describedby={local.help ? `${id}-help` : undefined}
          aria-invalid={local.error ? true : undefined}
          {...rest}
        />
        <Show when={local.error}>
          {(message) => <span class="ui-field__error" role="alert">{message()}</span>}
        </Show>
      </label>
      <Show when={local.help}>
        <div id={`${id}-help`} class="ui-field__help">{local.help}</div>
      </Show>
    </>
  );
}

type TextAreaFieldProps = {
  label: JSX.Element;
  error?: string;
  help?: JSX.Element;
  id?: string;
  variant?: "default" | "access";
} & JSX.TextareaHTMLAttributes<HTMLTextAreaElement>;

export function TextAreaField(props: TextAreaFieldProps) {
  const [local, rest] = splitProps(props, ["label", "error", "id", "help", "variant"]);
  const id = createUniqueId();

  return (
    <>
      <label class="ui-field" classList={{ "ui-field--access": local.variant === "access" }}>
        <span class="ui-field__label">{local.label}</span>
        <textarea
          class="ui-field__input ui-field__textarea"
          classList={{ "ui-field__input--error": Boolean(local.error) }}
          id={local.id ?? id}
          aria-describedby={local.help ? `${id}-help` : undefined}
          aria-invalid={local.error ? true : undefined}
          {...rest}
        />
        <Show when={local.error}>
          {(message) => <span class="ui-field__error" role="alert">{message()}</span>}
        </Show>
      </label>
      <Show when={local.help}>
        <div id={`${id}-help`} class="ui-field__help">{local.help}</div>
      </Show>
    </>
  );
}
