"use client";
import { useState } from "react";

const fileSize = (bytes: number) =>
  bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;

/** A button in a box you can also drop files onto, and the list of the files chosen. */
export function FilePicker(props: {
  files: File[];
  /** Called with every new choice, and with [] for "Clear". */
  onPick: (files: File[]) => void;
  accept: string;
  /** Button text while nothing is chosen. */
  label: string;
  /** What can be dropped, e.g. "PNG, JPEG or WebP, up to 5 MB each". */
  hint: string;
  /** Number the files, for uploads whose order matters. */
  numbered?: boolean;
  disabled?: boolean;
}) {
  const { files, onPick, disabled } = props;
  const [dragging, setDragging] = useState(false);
  return (
    <>
      <label
        className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center focus-within:ring-2 focus-within:ring-indigo-500 ${
          disabled
            ? "cursor-not-allowed border-zinc-200 bg-zinc-50 opacity-60"
            : dragging
              ? "cursor-pointer border-indigo-500 bg-indigo-50"
              : "cursor-pointer border-zinc-300 bg-zinc-50 hover:border-indigo-400 hover:bg-indigo-50/50"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!disabled) onPick([...e.dataTransfer.files]);
        }}
      >
        <span className={files.length ? "btn" : "btn-primary"}>{files.length ? "Choose other files" : props.label}</span>
        <span className="text-xs text-zinc-500">or drop them here · {props.hint}</span>
        <input
          type="file"
          multiple
          accept={props.accept}
          disabled={disabled}
          className="sr-only"
          onChange={(e) => {
            onPick([...(e.target.files ?? [])]);
            e.target.value = ""; // picking the same file again still counts as a change
          }}
        />
      </label>
      {files.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          {files.map((f, i) => (
            <span key={`${i}-${f.name}`} className="text-zinc-700">
              {props.numbered && <span className="text-zinc-400">{i + 1}. </span>}
              {f.name} <span className="text-zinc-400">· {fileSize(f.size)}</span>
            </span>
          ))}
          {!disabled && (
            <button type="button" className="text-xs text-zinc-500 underline hover:text-zinc-800" onClick={() => onPick([])}>
              Clear
            </button>
          )}
        </div>
      )}
    </>
  );
}
