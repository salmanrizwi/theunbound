import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, Archive, X, ShieldAlert } from 'lucide-react';
import { CalendarTask } from '../../../types';

interface DeleteTaskModalProps {
  isOpen: boolean;
  onClose: () => void;
  task: CalendarTask | null;
  onConfirmDelete: (reason: string) => void;
  onConfirmArchive: (reason: string) => void;
}

export const DeleteTaskModal: React.FC<DeleteTaskModalProps> = ({
  isOpen,
  onClose,
  task,
  onConfirmDelete,
  onConfirmArchive
}) => {
  const [reason, setReason] = useState('');

  // Escape key to close
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !task) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-slate-900/25 backdrop-blur-2xs animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200/90 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Delete or Archive Task</h3>
            <p className="text-xs text-slate-500 mt-0.5">Remove from active task list</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-4">
          <div className="p-3.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
            <p className="text-xs font-semibold text-slate-900">{task.title}</p>
            {task.assignedToName && (
              <p className="text-xs text-slate-500 mt-1">Assigned to {task.assignedToName}</p>
            )}
          </div>

          {/* Safety Confirmation Notice */}
          <div className="p-3.5 bg-emerald-50/60 border border-emerald-200/80 rounded-xl flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <div className="text-xs text-emerald-900 leading-relaxed">
              <strong className="font-semibold">Your business records are completely safe.</strong> Deleting or archiving this task will never delete the related Lead, Quotation, Booking, Supplier, or Customer record.
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Reason for Removal (Optional)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Completed via direct phone call, Duplicate task..."
              className="w-full px-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-[#00C6A6]/20 focus:border-[#00C6A6] focus:outline-hidden"
            />
          </div>

          {/* Actions */}
          <div className="space-y-2 pt-2">
            <button
              type="button"
              onClick={() => onConfirmArchive(reason)}
              className="w-full py-2.5 px-4 bg-[#00C6A6] hover:bg-[#00a88d] text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Archive Task (Recommended for History)</span>
            </button>

            <button
              type="button"
              onClick={() => onConfirmDelete(reason)}
              className="w-full py-2.5 px-4 bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Permanently Delete Task</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="w-full py-2 text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
