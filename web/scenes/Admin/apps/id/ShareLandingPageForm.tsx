"use client";

import { DecoratedButton } from "@/components/DecoratedButton";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { toast } from "react-toastify";

type Props = {
  appId: string;
  currentUrl: string | null;
};

export const ShareLandingPageForm = ({ appId, currentUrl }: Props) => {
  const router = useRouter();
  const [url, setUrl] = useState(currentUrl ?? "");
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const response = await fetch(
        `/api/admin/apps/${encodeURIComponent(appId)}/share-landing-page`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ share_landing_page_url: url.trim() || null }),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        toast.error(result.error ?? "Unable to save the landing page");
        return;
      }
      toast.success("Share landing page saved");
      router.refresh();
    } catch {
      toast.error("Unable to save the landing page");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="grid gap-2" onSubmit={submit}>
      <label
        className="text-14 font-semibold text-grey-900"
        htmlFor="share-url"
      >
        Share landing page URL
      </label>
      <p id="share-url-help" className="text-12 text-grey-500">
        Shared World ID links open this world.org page in a browser. Leave blank
        to use the World ID download page.
      </p>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <input
          id="share-url"
          aria-describedby="share-url-help"
          className="h-9 min-w-0 rounded-12 border border-grey-200 bg-grey-0 px-3 text-14 text-grey-900 outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          type="url"
          placeholder="https://world.org/…"
          maxLength={2048}
          disabled={saving}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <DecoratedButton
          className="h-9 px-4 py-1.5 text-12"
          type="submit"
          variant="secondary"
          disabled={url.trim() === (currentUrl ?? "")}
          loading={saving}
        >
          Save
        </DecoratedButton>
      </div>
    </form>
  );
};
