import { useCallback, useEffect, useState } from "react";
import { KeyRound, Pencil, Plus, Trash2 } from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { Modal } from "../../components/common/Modal";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";
import type { RoleCode } from "../../types/domain";

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: RoleCode;
  is_active: boolean;
  employee_id?: string | null;
  phone?: string | null;
}

export function TeamPage() {
  const { user: currentUser } = useAuth();
  const isSuperAdmin = currentUser?.role === "owner_super_admin";

  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create modal
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<RoleCode>("production_user");

  // Edit modal
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState<RoleCode>("production_user");
  const [editActive, setEditActive] = useState(true);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [newPassword, setNewPassword] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<UserRow[] | { items: UserRow[] }>("/users");
      setUsers(Array.isArray(res) ? res : res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load users");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest<UserRow>("/users", {
        method: "POST",
        body: { name, email, password, role },
      });
      setModalOpen(false);
      setName("");
      setEmail("");
      setPassword("");
      setNotice("User created.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create user");
    }
  };

  const openEdit = (u: UserRow) => {
    setEditing(u);
    setEditName(u.name);
    setEditRole(u.role);
    setEditActive(u.is_active);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest<UserRow>(`/users/${editing.id}`, {
        method: "PATCH",
        body: { name: editName, role: editRole, is_active: editActive },
      });
      setEditing(null);
      setNotice("User updated.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user");
    }
  };

  const handleToggleActive = async (u: UserRow) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest<UserRow>(`/users/${u.id}`, {
        method: "PATCH",
        body: { is_active: !u.is_active },
      });
      setNotice(`${u.name} ${u.is_active ? "deactivated" : "activated"}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user status");
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/users/${resetTarget.id}/reset-password`, {
        method: "POST",
        body: { new_password: newPassword },
      });
      setResetTarget(null);
      setNewPassword("");
      setNotice(`Password reset for ${resetTarget.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset password");
    }
  };

  const handleDelete = async (u: UserRow) => {
    if (!window.confirm(`Soft-delete user ${u.email}? They will no longer be able to sign in.`)) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/users/${u.id}`, { method: "DELETE" });
      setNotice(`${u.email} deleted.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete user");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Team &amp; Roles</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manage users, roles, activation status, password resets, and soft deletion.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-700"
        >
          <Plus className="h-4 w-4" /> Add User
        </button>
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="p-5">
            <LoadingState label="Loading team members..." />
          </div>
        ) : users.length === 0 ? (
          <div className="p-5">
            <EmptyState title="No users found" description="Create your first tenant user." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
                <tr>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="px-4 py-3 font-medium">{u.name}</td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{u.email}</td>
                    <td className="px-4 py-3">
                      <StatusBadge tone={u.role === "production_user" ? "warning" : "success"}>
                        {u.role}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={u.id === currentUser?.id}
                        onClick={() => void handleToggleActive(u)}
                        className="disabled:opacity-60"
                        title="Toggle active / inactive"
                      >
                        <StatusBadge tone={u.is_active ? "success" : "danger"}>
                          {u.is_active ? "Active" : "Disabled"}
                        </StatusBadge>
                      </button>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(u)}
                          title="Edit user & role"
                          className="rounded-md border border-slate-300 p-1.5 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setResetTarget(u)}
                          title="Reset password"
                          className="rounded-md border border-slate-300 p-1.5 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </button>
                        {u.id !== currentUser?.id ? (
                          <button
                            type="button"
                            onClick={() => void handleDelete(u)}
                            title="Soft-delete user"
                            className="rounded-md border border-rose-300 p-1.5 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create User Modal */}
      <Modal open={modalOpen} title="Add User" onClose={() => setModalOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="u-name">Full Name</label>
            <input id="u-name" required value={name} onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="u-email">Email</label>
            <input id="u-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="u-pw">Initial Password (min 10 chars)</label>
            <input id="u-pw" type="password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="u-role">Role</label>
            <select id="u-role" value={role} onChange={(e) => setRole(e.target.value as RoleCode)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900">
              <option value="production_user">Production User / Shift In-charge</option>
              <option value="company_admin">Company Admin / Management</option>
              {isSuperAdmin ? <option value="owner_super_admin">Owner / Super Admin</option> : null}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">Cancel</button>
            <button type="submit" className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">Create User</button>
          </div>
        </form>
      </Modal>

      {/* Edit User Modal */}
      <Modal open={Boolean(editing)} title="Edit User & Role" onClose={() => setEditing(null)}>
        <form onSubmit={(e) => void handleSaveEdit(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="eu-name">Full Name</label>
            <input id="eu-name" required value={editName} onChange={(e) => setEditName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="eu-role">Role</label>
            <select id="eu-role" value={editRole} onChange={(e) => setEditRole(e.target.value as RoleCode)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900">
              <option value="production_user">Production User / Shift In-charge</option>
              <option value="company_admin">Company Admin / Management</option>
              {isSuperAdmin ? <option value="owner_super_admin">Owner / Super Admin</option> : null}
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)}
              disabled={editing?.id === currentUser?.id} />
            Account active
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">Cancel</button>
            <button type="submit" className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">Save Changes</button>
          </div>
        </form>
      </Modal>

      {/* Reset Password Modal */}
      <Modal open={Boolean(resetTarget)} title={`Reset Password — ${resetTarget?.email ?? ""}`} onClose={() => setResetTarget(null)}>
        <form onSubmit={(e) => void handleResetPassword(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="rp-pw">New Password (min 10 chars)</label>
            <input id="rp-pw" type="password" minLength={10} required value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setResetTarget(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">Cancel</button>
            <button type="submit" className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">Reset Password</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
