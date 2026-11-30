import { LoginForm } from "./login-form";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { error } = await searchParams;
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="card w-full max-w-sm">
        <h1 className="mb-1 text-lg font-semibold">Marketing Autopilot</h1>
        <p className="mb-4 text-sm text-zinc-500">Sign in with a magic link.</p>
        {error === "not_allowed" && (
          <p className="mb-3 rounded bg-red-50 p-2 text-sm text-red-700">That email has no access. Ask the workspace owner to invite it on the Team page.</p>
        )}
        {error === "auth" && (
          <p className="mb-3 rounded bg-red-50 p-2 text-sm text-red-700">The sign-in link was invalid or expired.</p>
        )}
        <LoginForm />
      </div>
    </div>
  );
}
