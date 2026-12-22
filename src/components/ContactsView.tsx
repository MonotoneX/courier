import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  ArrowLeft,
  Building2,
  Download,
  Mail,
  Phone,
  Plus,
  Search,
  Trash2,
  Upload,
  User,
  Users,
} from "lucide-react";
import { api } from "@/lib/ipc";
import {
  useContacts,
  useDeleteContact,
  useSaveContact,
} from "@/lib/queries";
import { getInitials } from "@/lib/format";
import { useUiStore } from "@/store/uiStore";
import type { Contact } from "@/types/courier";

interface ContactFormState {
  id: string | null;
  accountId: string | null;
  name: string;
  email: string;
  phone: string;
  company: string;
  notes: string;
}

const emptyForm: ContactFormState = {
  id: null,
  accountId: null,
  name: "",
  email: "",
  phone: "",
  company: "",
  notes: "",
};

export function ContactsView() {
  const openComposer = useUiStore((s) => s.openComposer);
  const showToast = useUiStore((s) => s.showToast);

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const { data: contacts = [], isLoading } = useContacts(debouncedQuery || null);
  const saveContact = useSaveContact();
  const deleteContact = useDeleteContact();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<ContactFormState>(emptyForm);

  const selectContact = (c: Contact) => {
    setCreating(false);
    setSelectedId(c.id);
    setForm({
      id: c.id,
      accountId: c.accountId,
      name: c.name,
      email: c.email,
      phone: c.phone,
      company: c.company,
      notes: c.notes,
    });
  };

  const startNewContact = () => {
    setSelectedId(null);
    setCreating(true);
    setForm(emptyForm);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.email.trim()) {
      showToast("Email address is required", "error");
      return;
    }
    saveContact.mutate(
      {
        id: form.id,
        accountId: form.accountId,
        name: form.name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        company: form.company.trim(),
        notes: form.notes.trim(),
      },
      {
        onSuccess: (saved) => {
          showToast(form.id ? "Contact updated" : "Contact created", "success");
          setCreating(false);
          setSelectedId(saved.id);
          setForm({
            id: saved.id,
            accountId: saved.accountId,
            name: saved.name,
            email: saved.email,
            phone: saved.phone,
            company: saved.company,
            notes: saved.notes,
          });
        },
        onError: (err) =>
          showToast(
            err instanceof Error ? err.message : "Failed to save contact",
            "error",
          ),
      },
    );
  };

  const handleDelete = () => {
    if (!form.id) return;
    setConfirmDeleteOpen(true);
  };

  const confirmDeleteContact = () => {
    if (!form.id) return;
    setConfirmDeleteOpen(false);
    deleteContact.mutate(form.id, {
      onSuccess: () => {
        showToast("Contact deleted");
        setSelectedId(null);
        setCreating(false);
        setForm(emptyForm);
      },
      onError: (err) =>
        showToast(
          err instanceof Error ? err.message : "Failed to delete contact",
          "error",
        ),
    });
  };

  const importInputRef = useRef<HTMLInputElement>(null);

  const handleExportVcard = () => {
    if (contacts.length === 0) {
      showToast("No contacts to export", "error");
      return;
    }
    const vcards = contacts
      .map((c) =>
        [
          "BEGIN:VCARD",
          "VERSION:3.0",
          `FN:${(c.name || c.email).replace(/\r?\n/g, " ")}`,
          `EMAIL;TYPE=INTERNET:${c.email}`,
          c.phone ? `TEL:${c.phone}` : null,
          c.company ? `ORG:${c.company}` : null,
          c.notes ? `NOTE:${c.notes.replace(/\r?\n/g, "\\n")}` : null,
          "END:VCARD",
        ]
          .filter(Boolean)
          .join("\r\n"),
      )
      .join("\r\n");
    const blob = new Blob([vcards], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "courier-contacts.vcf";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${contacts.length} contact(s) as vCard`, "success");
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const imported: Array<{
        name: string;
        email: string;
        phone: string;
        company: string;
        notes: string;
      }> = [];

      if (
        file.name.toLowerCase().endsWith(".vcf") ||
        text.includes("BEGIN:VCARD")
      ) {
        const blocks = text.split(/BEGIN:VCARD/i).slice(1);
        for (const block of blocks) {
          const lines = block.split(/\r?\n/);
          let name = "";
          let email = "";
          let phone = "";
          let company = "";
          let notes = "";
          for (const line of lines) {
            const idx = line.indexOf(":");
            if (idx === -1) continue;
            const key = line.slice(0, idx).toUpperCase().split(";")[0];
            const val = line.slice(idx + 1).trim();
            if (key === "FN" && !name) name = val;
            else if (key === "EMAIL" && !email) email = val;
            else if (key === "TEL" && !phone) phone = val;
            else if (key === "ORG" && !company) company = val;
            else if (key === "NOTE" && !notes) notes = val.replace(/\\n/g, "\n");
          }
          if (email.includes("@")) {
            imported.push({ name, email, phone, company, notes });
          }
        }
      } else {
        // Simple CSV: name,email,phone,company,notes (optional header row)
        const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
        for (let i = 0; i < lines.length; i++) {
          const cols = lines[i]!.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
          if (i === 0 && cols.some((c) => c.toLowerCase() === "email")) continue;
          const emailCol = cols.find((c) => c.includes("@")) ?? "";
          if (!emailCol) continue;
          const emailIdx = cols.indexOf(emailCol);
          imported.push({
            name: emailIdx === 0 ? "" : (cols[0] ?? ""),
            email: emailCol,
            phone: cols[emailIdx + 1] ?? "",
            company: cols[emailIdx + 2] ?? "",
            notes: cols[emailIdx + 3] ?? "",
          });
        }
      }

      if (imported.length === 0) {
        showToast("No valid contacts found in file", "error");
        return;
      }

      for (const c of imported) {
        await api.saveContact({
          id: null,
          accountId: null,
          ...c,
        });
      }
      showToast(`Imported ${imported.length} contact(s)`, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to import contacts",
        "error",
      );
    } finally {
      if (importInputRef.current) importInputRef.current.value = "";
    }
  };

  const showEditor = creating || selectedId !== null;

  return (
    <div className="flex h-full flex-1 min-w-0 bg-bg">
      {/* Left list */}
      <section
        aria-label="Contacts list"
        className={`${
          showEditor ? "hidden md:flex" : "flex"
        } h-full w-full shrink-0 flex-col bg-bg md:w-72 md:border-r md:border-border lg:w-80`}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-border px-3">
          <h2 className="text-sm font-semibold tracking-tight text-fg">
            Contacts
          </h2>
          <div className="flex items-center gap-1">
            <input
              ref={importInputRef}
              type="file"
              accept=".vcf,.csv,text/vcard,text/csv"
              className="hidden"
              onChange={(e) => void handleImportFile(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              title="Import vCard (.vcf) or CSV"
              aria-label="Import contacts"
              className="rounded-md border border-border bg-surface p-1.5 text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleExportVcard}
              title="Export contacts as vCard (.vcf)"
              aria-label="Export contacts as vCard"
              className="rounded-md border border-border bg-surface p-1.5 text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={startNewContact}
              className="flex items-center gap-1 rounded-md bg-fg px-2.5 py-1 text-xs font-medium text-bg transition-opacity hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New
            </button>
          </div>
        </div>

        <div className="shrink-0 border-b border-border p-2.5">
          <div className="flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1.5 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30">
            <Search className="h-3.5 w-3.5 text-fg-muted" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search contacts"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search contacts..."
              className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-muted focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="space-y-2 p-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="h-14 animate-pulse rounded-md border border-border bg-surface"
                />
              ))}
            </div>
          ) : contacts.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center">
              <Users className="mb-2 h-6 w-6 text-fg-muted/60" aria-hidden="true" />
              <p className="text-sm font-medium text-fg">No contacts yet</p>
              <p className="mt-1 max-w-xs text-xs leading-relaxed text-fg-muted">
                Create a contact or sync an account to populate your directory.
              </p>
            </div>
          ) : (
            contacts.map((c) => {
              const isSelected = selectedId === c.id && !creating;
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => selectContact(c)}
                  className={`flex w-full items-center gap-3 border-b border-border px-3 py-2.5 text-left transition-colors ${
                    isSelected ? "bg-surface-2" : "hover:bg-surface"
                  }`}
                >
                  <div
                    aria-hidden="true"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface font-mono text-xs font-medium text-fg"
                  >
                    {getInitials(c.name, c.email)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-fg">
                      {c.name || c.email}
                    </div>
                    <div className="truncate font-mono text-xs text-fg-muted">
                      {c.email}
                    </div>
                  </div>
                  {c.company && (
                    <span className="hidden max-w-[6rem] truncate rounded border border-border bg-surface px-1.5 py-0.5 text-xs text-fg-muted sm:inline">
                      {c.company}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Right detail / edit panel */}
      <main
        className={`${
          showEditor ? "flex" : "hidden md:flex"
        } flex-1 flex-col overflow-y-auto p-4 sm:p-6`}
      >
        {!showEditor ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <div
              aria-hidden="true"
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface text-fg-muted"
            >
              <User className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-sm font-medium text-fg">
              Select a contact
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-fg-muted">
              View or edit details, or create a new contact.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSave} className="mx-auto w-full max-w-xl space-y-5">
            <button
              type="button"
              onClick={() => {
                setSelectedId(null);
                setCreating(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg md:hidden"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to contacts
            </button>

            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
              <div className="flex min-w-0 items-center gap-3">
                <div
                  aria-hidden="true"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface-2 font-mono text-sm font-semibold text-fg"
                >
                  {getInitials(form.name, form.email)}
                </div>
                <div className="min-w-0">
                  <h1 className="truncate text-base font-semibold tracking-tight text-fg">
                    {creating
                      ? "New Contact"
                      : form.name || form.email || "Edit Contact"}
                  </h1>
                  {form.email && !creating && (
                    <p className="truncate font-mono text-xs text-fg-muted">
                      {form.email}
                    </p>
                  )}
                </div>
              </div>

              {!creating && form.email && (
                <button
                  type="button"
                  onClick={() =>
                    openComposer({
                      mode: "new",
                      to: form.name
                        ? `${form.name} <${form.email}>`
                        : form.email,
                    })
                  }
                  className="flex shrink-0 items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-xs font-medium text-bg transition-opacity hover:opacity-90"
                >
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  Send Email
                </button>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-fg-muted">
                  <User className="h-3.5 w-3.5" aria-hidden="true" />
                  Full Name
                </span>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Jane Doe"
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                />
              </label>

              <label className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-fg-muted">
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  Email Address *
                </span>
                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="jane@company.com"
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                />
              </label>

              <label className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-fg-muted">
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                  Phone
                </span>
                <input
                  type="text"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder="+1 (555) 123-4567"
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                />
              </label>

              <label className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-fg-muted">
                  <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Company
                </span>
                <input
                  type="text"
                  value={form.company}
                  onChange={(e) =>
                    setForm({ ...form, company: e.target.value })
                  }
                  placeholder="Acme Inc."
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-xs text-fg placeholder:text-fg-muted/80 focus:border-accent"
                />
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-fg-muted">Notes</span>
              <textarea
                rows={4}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Additional context, role, or notes..."
                className="w-full rounded-md border border-border bg-surface px-3 py-2 text-xs leading-relaxed text-fg placeholder:text-fg-muted/80 focus:border-accent"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              {form.id ? (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleteContact.isPending}
                  className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs text-danger transition-colors hover:border-danger/50 hover:bg-danger/10 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete Contact
                </button>
              ) : (
                <div />
              )}

              <button
                type="submit"
                disabled={saveContact.isPending}
                className="rounded-md bg-fg px-4 py-1.5 text-xs font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {saveContact.isPending ? "Saving..." : "Save Contact"}
              </button>
            </div>
          </form>
        )}
      </main>
      <ConfirmDialog
        open={confirmDeleteOpen}
        title={`Delete ${form.name || form.email || "contact"}?`}
        description="This contact will be permanently removed from your local address book."
        confirmLabel="Delete Contact"
        tone="danger"
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={confirmDeleteContact}
      />
    </div>
  );
}
