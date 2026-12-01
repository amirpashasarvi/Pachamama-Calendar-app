import React, { useState, useEffect, useMemo } from 'react';
import Modal from '@/components/ui/Modal';
import { ConfigOption, UserRecord, UserRole, Room, RetreatType, TeamPosition, CalendarDisplaySettings, CalendarDisplayField, ActivityLogEntry, Retreat, VenueHire, Booking } from '@/types';
import { buildRecoverableItems, daysRemaining, recoverableKey, restoreDeletedItem, RecoverableItem } from '@/lib/recoverDeleted';
import RetreatProgramsPanel from '@/components/settings/RetreatProgramsPanel';
import { db, handleFirestoreError, OperationType } from '@/services/firebase';
import { collection, addDoc, updateDoc, doc, deleteDoc, deleteField, writeBatch, setDoc, query, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { Trash2, Plus, Save, ChevronRight, ChevronLeft, Shield, User, Pencil, GripVertical, Layout, Check, AlertCircle, ClipboardList, RotateCcw, Calendar } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { cn } from '@/lib/utils';
import { APP_COLOR_PALETTE } from '@/lib/colorPalette';
import firebaseConfig from '../../../firebase-applet-config.json';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

type SettingsView = 'menu' | 'types' | 'channels' | 'paymentChannels' | 'expenseCategories' | 'users' | 'rooms' | 'retreats' | 'roster' | 'display' | 'activity';

export interface SettingsOpenOptions {
  view?: SettingsView;
  retreatRunId?: string;
  addRetreatRun?: boolean;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  bookingTypes: ConfigOption[];
  bookingChannels: ConfigOption[];
  paymentChannels: ConfigOption[];
  expenseCategories: ConfigOption[];
  users: UserRecord[];
  rooms: Room[];
  retreatTypes: RetreatType[];
  retreats: Retreat[];
  venueHires: VenueHire[];
  deletedBookings: Booking[];
  deletedVenueHires: VenueHire[];
  currentUserName?: string;
  currentUserEmail?: string;
  teamPositions: TeamPosition[];
  displaySettings: CalendarDisplaySettings | null;
  openOptions?: SettingsOpenOptions | null;
  onOpenOptionsHandled?: () => void;
}

const COLORS = APP_COLOR_PALETTE;
const DEFAULT_CONFIG_FORM = { name: '', color: COLORS[0], commission: '' as number | '', lastCalendarYear: '' as number | '' };
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const userDocIdFromEmail = (email: string) => normalizeEmail(email);

function SortableItem({ id, children, disabled }: { id: string, children: React.ReactNode, key?: string, disabled?: boolean }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id, disabled });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 10 : 0,
    opacity: isDragging ? 0.5 : 1
  };

  return (
    <div ref={setNodeRef} style={style} className="relative group">
      <div {...attributes} {...listeners} className="absolute left-2 top-1/2 -translate-y-1/2 p-2 cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 opacity-0 group-hover:opacity-100 transition-opacity z-10">
        <GripVertical size={14} />
      </div>
      {children}
    </div>
  );
}

export default function SettingsModal({ isOpen, onClose, bookingTypes, bookingChannels, paymentChannels, expenseCategories, users, rooms, retreatTypes, retreats, venueHires, deletedBookings, deletedVenueHires, currentUserName = '', currentUserEmail = '', teamPositions, displaySettings, openOptions, onOpenOptionsHandled }: SettingsModalProps) {
  const [view, setView] = useState<SettingsView>('menu');
  const [limitWarning, setLimitWarning] = useState<boolean>(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );
  
  // Local optimistic order for drag-to-reorder (avoids visual revert during Firestore round-trip)
  const [localOrders, setLocalOrders] = useState<Record<string, ConfigOption[]>>({});

  // Generic state for Types/Channels editing
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formData, setFormData] = useState(DEFAULT_CONFIG_FORM);
  const [isAdding, setIsAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // User Management state
  const [userFormData, setUserFormData] = useState({ email: '', name: '', role: 'staff' as UserRole });
  const [editingUserId, setEditingUserId] = useState<string | null>(null);

  // Activity Log state
  const [activityLog, setActivityLog] = useState<ActivityLogEntry[]>([]);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);

  const recoverableItems = useMemo(
    () => buildRecoverableItems(deletedBookings, deletedVenueHires),
    [deletedBookings, deletedVenueHires],
  );

  const recoverableKeys = useMemo(
    () => new Set(recoverableItems.map(item => recoverableKey(item.entityType, item.id))),
    [recoverableItems],
  );

  const handleRestore = async (item: RecoverableItem) => {
    const key = recoverableKey(item.entityType, item.id);
    setRestoringKey(key);
    try {
      await restoreDeletedItem({
        collectionName: item.collectionName,
        entityType: item.entityType,
        id: item.id,
        name: item.name,
        userName: currentUserName,
        userEmail: currentUserEmail,
      });
    } catch {
      // handleFirestoreError already surfaced
    } finally {
      setRestoringKey(null);
    }
  };

  const renderRecoverableRow = (item: RecoverableItem, compact = false) => {
    const key = recoverableKey(item.entityType, item.id);
    const remaining = daysRemaining(item.deletedAt);
    const isExpiringSoon = remaining <= 5;
    const isRestoring = restoringKey === key;

    return (
      <div
        key={key}
        className={cn(
          'flex items-center gap-3 rounded-xl border border-gray-100 bg-gray-50',
          compact ? 'p-2.5' : 'p-3',
        )}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-bold text-gray-800 truncate">{item.name}</span>
            <span className="text-[10px] font-bold px-1.5 py-0.5 bg-gray-200 text-gray-500 rounded uppercase tracking-wide shrink-0">
              {item.badge}
            </span>
          </div>
          <div className="flex items-center gap-3 mt-1 flex-wrap">
            <span className="text-xs text-gray-500 flex items-center gap-1">
              <Calendar size={10} />
              {item.dateRange}
            </span>
            <span className={cn('text-[10px] font-black', isExpiringSoon ? 'text-rose-500' : 'text-amber-500')}>
              {remaining}d left
            </span>
          </div>
        </div>
        <button
          type="button"
          disabled={isRestoring}
          onClick={() => handleRestore(item)}
          className="flex items-center gap-1.5 px-3 py-2.5 bg-white border border-gray-200 rounded-xl text-xs font-bold text-gray-700 hover:bg-gray-50 transition-colors shrink-0 disabled:opacity-50"
        >
          <RotateCcw size={12} />
          {isRestoring ? 'Restoring…' : 'Restore'}
        </button>
      </div>
    );
  };

  useEffect(() => {
    if (view !== 'activity') return;
    const q = query(collection(db, 'activityLog'), orderBy('timestamp', 'desc'), limit(50));
    const unsub = onSnapshot(q, snap => {
      setActivityLog(snap.docs.map(d => ({ id: d.id, ...d.data() } as ActivityLogEntry)));
    });
    return unsub;
  }, [view]);

  useEffect(() => {
    if (!isOpen) {
      setView('menu');
      resetForms();
      return;
    }
    if (openOptions?.view) {
      setView(openOptions.view);
    }
  }, [isOpen, openOptions?.view]);

  const resetForms = () => {
    setEditingId(null);
    setFormData(DEFAULT_CONFIG_FORM);
    setIsAdding(false);
    setUserFormData({ email: '', name: '', role: 'staff' });
    setEditingUserId(null);
    setConfirmDeleteId(null);
    setSaveError(null);
    setIsSaving(false);
  };

  const navigateToView = (nextView: SettingsView) => {
    resetForms();
    setView(nextView);
  };

  const startAddConfigOption = () => {
    setEditingId(null);
    setConfirmDeleteId(null);
    setSaveError(null);
    setFormData(DEFAULT_CONFIG_FORM);
    setIsAdding(true);
  };

  const handleBack = () => {
    navigateToView('menu');
  };

  const handleSaveOption = async (collectionName: string) => {
    const name = formData.name.trim();
    if (!name) {
      setSaveError('Name is required.');
      return;
    }

    setSaveError(null);
    setIsSaving(true);

    const data: any = { 
      name, 
      color: formData.color || COLORS[0]
    };
    
    if (collectionName === 'bookingChannels' || collectionName === 'paymentChannels') {
      data.commission = Number(formData.commission) || 0;
    }

    // Add defaults for new rooms
    if (collectionName === 'rooms') {
      const through = formData.lastCalendarYear;
      if (through === '' || through == null) {
        if (editingId) data.lastCalendarYear = deleteField();
      } else {
        const year = Math.round(Number(through));
        if (!Number.isFinite(year) || year < 2000 || year > 2100) {
          setSaveError('Enter a year between 2000 and 2100, or leave it empty.');
          setIsSaving(false);
          return;
        }
        data.lastCalendarYear = year;
      }
      if (!editingId) {
        data.type = 'Private Room';
        data.description = '';
        data.equipment = '';
        data.size = '';
        data.guestCount = 2;
        data.additionalBeds = 0;
        data.singleBeds = 0;
        data.doubleBeds = 0;
        data.order = rooms.length;
      }
    }

    if (collectionName === 'teamPositions' && !editingId) {
      data.order = teamPositions.length;
    }

    if ((collectionName === 'bookingTypes' || collectionName === 'bookingChannels' || collectionName === 'paymentChannels' || collectionName === 'expenseCategories') && !editingId) {
      const currentOptions = collectionName === 'bookingTypes'
        ? bookingTypes
        : collectionName === 'bookingChannels'
          ? bookingChannels
          : collectionName === 'paymentChannels'
            ? paymentChannels
            : expenseCategories;
      data.sortOrder = currentOptions.length;
    }

    try {
      if (editingId) {
        await updateDoc(doc(db, collectionName, editingId), data);
      } else {
        await addDoc(collection(db, collectionName), data);
      }
      resetForms();
    } catch (err) {
      console.error('Settings save failed:', { collectionName, projectId: firebaseConfig.projectId, err });
      const code = (err as { code?: string })?.code;
      if (code === 'permission-denied') {
        setSaveError(
          collectionName === 'expenseCategories' || collectionName === 'monthlyExpenses'
            ? 'Permission denied saving finances data. In Firebase Console, open project pachamama-calendar → Firestore → Rules, and confirm the expenseCategories and monthlyExpenses rules are published.'
            : 'Permission denied. Confirm you are signed in as an admin and that Firestore rules are published for project pachamama-calendar.'
        );
      } else if (code === 'not-found' && editingId) {
        setSaveError('This item no longer exists. Cancel and add it again.');
        setEditingId(null);
      } else {
        setSaveError('Could not save. Please try again.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteOption = async (collectionName: string, id: string) => {
    try {
      await deleteDoc(doc(db, collectionName, id));
      setConfirmDeleteId(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${collectionName}/${id}`);
    }
  };

  const handleSaveUser = async () => {
    if (!editingUserId || !userFormData.email || !userFormData.name) return;
    const normalizedEmail = normalizeEmail(userFormData.email);
    try {
      console.log('User update request', { id: editingUserId, email: normalizedEmail, role: userFormData.role });
      await updateDoc(doc(db, 'users', editingUserId), {
        name: userFormData.name,
        email: normalizedEmail,
        role: userFormData.role,
      });
      resetForms();
    } catch (err) {
      console.error('User update failed', { id: editingUserId, error: err });
      handleFirestoreError(err, OperationType.UPDATE, `users/${editingUserId}`);
    }
  };

  const handleCreateUser = async () => {
    if (!userFormData.email || !userFormData.name) return;
    const now = new Date().toISOString();
    const normalizedEmail = normalizeEmail(userFormData.email);
    const id = userDocIdFromEmail(normalizedEmail);
    try {
      console.log('User create request', { id, email: normalizedEmail, role: userFormData.role });
      await setDoc(doc(db, 'users', id), {
        uid: '',
        name: userFormData.name,
        email: normalizedEmail,
        role: userFormData.role,
        createdAt: now,
      });
      resetForms();
    } catch (err) {
      console.error('User create failed', { id, error: err });
      handleFirestoreError(err, OperationType.CREATE, `users/${id}`);
    }
  };

  const handleDeleteUser = async (id: string) => {
    try {
      console.log('User delete request', { id });
      await deleteDoc(doc(db, 'users', id));
      setConfirmDeleteId(null);
    } catch (err) {
      console.error('User delete failed', { id, error: err });
      handleFirestoreError(err, OperationType.DELETE, `users/${id}`);
    }
  };

  const handleRoomsDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    
    if (over && active.id !== over.id) {
      const oldIndex = rooms.findIndex((room) => room.id === active.id);
      const newIndex = rooms.findIndex((room) => room.id === over.id);
      
      if (oldIndex !== -1 && newIndex !== -1) {
        const newOrder = arrayMove(rooms, oldIndex, newIndex);
        
        // Update Firestore
        const batch = writeBatch(db);
        newOrder.forEach((room: Room, index: number) => {
          const roomRef = doc(db, 'rooms', room.id);
          batch.update(roomRef, { order: index });
        });

        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, 'rooms');
        }
      }
    }
  };

  const handleRosterDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    
    if (over && active.id !== over.id) {
      const oldIndex = teamPositions.findIndex((p) => p.id === active.id);
      const newIndex = teamPositions.findIndex((p) => p.id === over.id);
      
      if (oldIndex !== -1 && newIndex !== -1) {
        const newOrder = arrayMove(teamPositions, oldIndex, newIndex);
        
        // Update Firestore
        const batch = writeBatch(db);
        newOrder.forEach((pos: TeamPosition, index: number) => {
          const posRef = doc(db, 'teamPositions', pos.id);
          batch.update(posRef, { order: index });
        });

        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, 'teamPositions');
        }
      }
    }
  };

  const handleConfigDragEnd = async (event: DragEndEvent, options: ConfigOption[], collectionName: string) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = options.findIndex(o => o.id === active.id);
    const newIndex = options.findIndex(o => o.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = arrayMove(options, oldIndex, newIndex);
    // Update UI immediately without waiting for Firestore
    setLocalOrders(prev => ({ ...prev, [collectionName]: reordered }));
    const batch = writeBatch(db);
    reordered.forEach((item, index) => {
      batch.update(doc(db, collectionName, item.id), { sortOrder: index });
    });
    try {
      await batch.commit();
      // Firestore confirmed — clear local override (onSnapshot will provide the correct order)
      setLocalOrders(prev => { const next = { ...prev }; delete next[collectionName]; return next; });
    } catch (err) {
      // Revert local state on error
      setLocalOrders(prev => { const next = { ...prev }; delete next[collectionName]; return next; });
      handleFirestoreError(err, OperationType.UPDATE, collectionName);
    }
  };

  const handleDisplayDragEnd = async (event: DragEndEvent, fieldSet: 'bookingBarFields' | 'teamRosterBarFields') => {
    const { active, over } = event;
    if (!displaySettings || !over || active.id === over.id) return;

    const fields = displaySettings[fieldSet];
    const oldIndex = fields.findIndex(f => f.id === active.id);
    const newIndex = fields.findIndex(f => f.id === over.id);

    if (oldIndex !== -1 && newIndex !== -1) {
      const newOrder = arrayMove(fields, oldIndex, newIndex);
      try {
        await setDoc(doc(db, 'settings', 'calendarDisplay'), {
          ...displaySettings,
          [fieldSet]: newOrder
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, 'calendarDisplay');
      }
    }
  };

  const toggleDisplayField = async (fieldId: string, fieldSet: 'bookingBarFields' | 'teamRosterBarFields') => {
    if (!displaySettings) return;
    
    const fields = [...displaySettings[fieldSet]];
    const index = fields.findIndex(f => f.id === fieldId);
    if (index === -1) return;

    // Check constraints
    if (fieldId === 'guestName' || fieldId === 'name') return;

    const currentlyEnabledCount = fields.filter(f => f.enabled).length;
    const willBeEnabled = !fields[index].enabled;

    if (fieldSet === 'bookingBarFields' && willBeEnabled && currentlyEnabledCount >= 5) {
      setLimitWarning(true);
      setTimeout(() => setLimitWarning(false), 3000);
      return;
    }

    fields[index] = { ...fields[index], enabled: willBeEnabled };

    try {
      await setDoc(doc(db, 'settings', 'calendarDisplay'), {
        ...displaySettings,
        [fieldSet]: fields
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'calendarDisplay');
    }
  };

  const renderCalendarDisplayManagement = () => {
    if (!displaySettings) return null;

    return (
      <div className="space-y-8 animate-in fade-in slide-in-from-right-4 duration-200">
        <div className="flex items-center gap-3 mb-2">
          <button onClick={handleBack} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
            <ChevronLeft size={20} className="text-gray-500" />
          </button>
          <h3 className="font-bold text-lg">Calendar bar fields</h3>
        </div>

        {/* Booking Bars Section */}
        <div className="space-y-4">
          <div>
            <h4 className="text-sm font-bold text-gray-900 mb-1">Booking Bars</h4>
            <p className="text-[10px] text-gray-500">Enable and reorder fields shown on booking bars (Max 5)</p>
          </div>

          <div className="space-y-2">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={(e) => handleDisplayDragEnd(e, 'bookingBarFields')}
            >
              <SortableContext 
                items={displaySettings.bookingBarFields.map(f => f.id)}
                strategy={verticalListSortingStrategy}
              >
                {displaySettings.bookingBarFields.map(field => (
                  <SortableItem key={field.id} id={field.id}>
                    <div className="flex items-center justify-between p-3 bg-white border rounded-xl hover:shadow-sm transition-shadow group ml-8">
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => toggleDisplayField(field.id, 'bookingBarFields')}
                          className={cn(
                            "w-5 h-5 rounded-md border-2 transition-all flex items-center justify-center",
                            field.enabled 
                              ? "bg-blue-600 border-blue-600 text-white" 
                              : "border-gray-200 text-transparent"
                          )}
                          disabled={field.id === 'guestName'}
                        >
                          <Check size={14} strokeWidth={3} />
                        </button>
                        <span className={cn(
                          "text-sm font-semibold",
                          field.enabled ? "text-gray-700" : "text-gray-400"
                        )}>
                          {field.label}
                          {field.id === 'guestName' && <span className="ml-2 text-[10px] text-gray-400 font-normal">(Required)</span>}
                        </span>
                      </div>
                    </div>
                  </SortableItem>
                ))}
              </SortableContext>
            </DndContext>
          </div>
          
          {limitWarning && (
            <div className="flex items-center gap-2 text-rose-500 bg-rose-50 p-2 rounded-lg animate-in fade-in slide-in-from-top-1">
              <AlertCircle size={14} />
              <span className="text-[10px] font-bold">Maximum 5 fields reached</span>
            </div>
          )}
        </div>

        {/* Staff & Volunteers Bars Section */}
        <div className="space-y-4">
          <div>
            <h4 className="text-sm font-bold text-gray-900 mb-1">Staff & Volunteers Bars</h4>
            <p className="text-[10px] text-gray-500">Customize fields for staff & volunteer assignment bars</p>
          </div>

          <div className="space-y-2">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={(e) => handleDisplayDragEnd(e, 'teamRosterBarFields')}
            >
              <SortableContext 
                items={displaySettings.teamRosterBarFields.map(f => f.id)}
                strategy={verticalListSortingStrategy}
              >
                {displaySettings.teamRosterBarFields.map(field => (
                  <SortableItem key={field.id} id={field.id}>
                    <div className="flex items-center justify-between p-3 bg-white border rounded-xl hover:shadow-sm transition-shadow group ml-8">
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => toggleDisplayField(field.id, 'teamRosterBarFields')}
                          className={cn(
                            "w-5 h-5 rounded-md border-2 transition-all flex items-center justify-center",
                            field.enabled 
                              ? "bg-blue-600 border-blue-600 text-white" 
                              : "border-gray-200 text-transparent"
                          )}
                          disabled={field.id === 'name'}
                        >
                          <Check size={14} strokeWidth={3} />
                        </button>
                        <span className={cn(
                          "text-sm font-semibold",
                          field.enabled ? "text-gray-700" : "text-gray-400"
                        )}>
                          {field.label}
                          {field.id === 'name' && <span className="ml-2 text-[10px] text-gray-400 font-normal">(Required)</span>}
                        </span>
                      </div>
                    </div>
                  </SortableItem>
                ))}
              </SortableContext>
            </DndContext>
          </div>
        </div>
      </div>
    );
  };

  const renderRoomsManagement = () => (
    <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-200">
      <div className="flex items-center gap-3 mb-2">
        <button onClick={handleBack} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
          <ChevronLeft size={20} className="text-gray-500" />
        </button>
        <h3 className="font-bold text-lg">Rooms</h3>
      </div>

      {!isAdding && !editingId && (
        <button
          onClick={() => {
            setIsAdding(true);
            setFormData({ name: '', color: '#36454F', commission: '', lastCalendarYear: '' });
          }}
          className="w-full py-2.5 flex items-center justify-center gap-2 bg-black text-white rounded-xl text-xs font-bold hover:bg-gray-800 transition-colors"
        >
          <Plus size={14} /> Add New Room
        </button>
      )}

      {(isAdding || editingId) && (
        <div className="p-4 bg-gray-50 rounded-2xl border border-gray-200 space-y-4 animate-in fade-in slide-in-from-top-2">
          <div>
            <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Room Name</label>
            <input
              autoFocus
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none"
              value={formData.name}
              onChange={e => setFormData({ ...formData, name: e.target.value })}
              placeholder="Room name..."
            />
          </div>

          <div>
            <label className="block text-[10px] font-bold text-gray-400 mb-2 uppercase">Color Badge</label>
            <div className="flex flex-wrap gap-2">
              {COLORS.map(c => (
                <button
                  key={c}
                  type="button"
                  className={`w-6 h-6 rounded-full border-2 transition-transform hover:scale-110 active:scale-90 ${formData.color === c ? 'border-black' : 'border-transparent'}`}
                  style={{ backgroundColor: c }}
                  onClick={() => setFormData({ ...formData, color: c })}
                />
              ))}
            </div>
          </div>
          <div>
            <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Show on calendar through</label>
            <input
              type="number"
              min={2000}
              max={2100}
              placeholder="Always"
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none"
              value={formData.lastCalendarYear}
              onChange={e => setFormData({ ...formData, lastCalendarYear: e.target.value === '' ? '' : Number(e.target.value) })}
            />
            <p className="text-[11px] text-gray-400 mt-1">Leave empty to show this room every year. Set 2026 to hide the row from 2027 on. Bookings stay.</p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => handleSaveOption('rooms')}
              className="flex-1 py-2.5 bg-black text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 hover:bg-gray-800 transition-colors"
            >
              <Save size={14} /> {editingId ? 'Update Room' : 'Create Room'}
            </button>
            <button
              onClick={resetForms}
              className="px-4 py-2.5 bg-white border border-gray-200 text-gray-500 rounded-xl text-xs font-bold hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2 max-h-[400px] overflow-y-auto pr-2 scrollbar-thin">
        {rooms.length === 0 ? (
          <div className="py-12 text-center text-gray-400 text-xs italic">
            No rooms found. Add one above.
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleRoomsDragEnd}
          >
            <SortableContext 
              items={rooms.map(r => r.id)}
              strategy={verticalListSortingStrategy}
            >
              {rooms.map(room => (
                <SortableItem key={room.id} id={room.id}>
                  <div className="flex items-center justify-between p-3 bg-white border rounded-xl hover:shadow-sm transition-shadow group ml-8">
                    <div className="flex items-center gap-3">
                      <div className="w-3 h-3 rounded-full" style={{ backgroundColor: room.color }} />
                      <span className="text-sm font-semibold text-gray-700">{room.name}</span>
                      {room.lastCalendarYear ? (
                        <span className="text-[10px] font-bold text-gray-400">through {room.lastCalendarYear}</span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                      {confirmDeleteId === room.id ? (
                        <div className="flex items-center gap-2 animate-in fade-in slide-in-from-right-2">
                          <span className="text-[10px] font-bold text-gray-500 italic">Delete this room?</span>
                          <button
                            onClick={() => handleDeleteOption('rooms', room.id)}
                            className="px-2 py-1 bg-rose-500 text-white text-[10px] font-bold rounded hover:bg-rose-600 transition-colors"
                          >
                            Yes, delete
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 bg-gray-100 text-gray-500 text-[10px] font-bold rounded hover:bg-gray-200 transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            onClick={() => {
                              setEditingId(room.id);
                              setFormData({ 
                                name: room.name, 
                                color: room.color,
                                commission: 0,
                                lastCalendarYear: room.lastCalendarYear || '',
                              });
                              setIsAdding(false);
                              setConfirmDeleteId(null);
                            }}
                            className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(room.id)}
                            className="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </SortableItem>
              ))}
            </SortableContext>
          </DndContext>
        )}
      </div>
    </div>
  );

  const renderRetreatsManagement = () => (
    <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-200">
      <div className="flex items-center gap-3 mb-2">
        <button onClick={handleBack} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
          <ChevronLeft size={20} className="text-gray-500" />
        </button>
        <h3 className="font-bold text-lg">Our Retreats</h3>
      </div>

      <p className="text-xs text-gray-500 -mt-4">
        Each program groups its calendar runs. Expand a program to edit dates and facilitators.
      </p>

      <RetreatProgramsPanel
        retreats={retreats}
        retreatTypes={retreatTypes}
        venueHires={venueHires}
        focusRunId={openOptions?.retreatRunId}
        startAdding={openOptions?.addRetreatRun}
        onFocusHandled={onOpenOptionsHandled}
      />
    </div>
  );

  const renderConfigList = (rawOptions: ConfigOption[], collectionName: string, label: string) => {
    const options = localOrders[collectionName] ?? rawOptions;
    const isChannel = collectionName === 'bookingChannels' || collectionName === 'paymentChannels';
    
    return (
      <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-200">
        <div className="flex items-center gap-3 mb-2">
          <button onClick={handleBack} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
            <ChevronLeft size={20} className="text-gray-500" />
          </button>
          <h3 className="font-bold text-lg">{label}</h3>
        </div>

        {!isAdding && !editingId && (
          <button
            type="button"
            onClick={startAddConfigOption}
            className="w-full py-2.5 flex items-center justify-center gap-2 bg-black text-white rounded-xl text-xs font-bold hover:bg-gray-800 transition-colors"
          >
            <Plus size={14} /> Add New Option
          </button>
        )}

        {(isAdding || editingId) && (
          <div className="p-4 bg-gray-50 rounded-2xl border border-gray-200 space-y-4 animate-in fade-in slide-in-from-top-2">
            <div>
              <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Name</label>
              <input
                autoFocus
                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                placeholder="Option name..."
              />
            </div>

            {isChannel && (
              <div>
                <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Commission %</label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none pr-10"
                    value={formData.commission}
                    onChange={e => setFormData({ ...formData, commission: e.target.value === '' ? '' : Number(e.target.value) })}
                    placeholder="0"
                  />
                  <div className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 font-bold">%</div>
                </div>
              </div>
            )}

            <div>
              <label className="block text-[10px] font-bold text-gray-400 mb-2 uppercase">Color Badge</label>
              <div className="flex flex-wrap gap-2">
                {COLORS.map(c => (
                  <button
                    key={c}
                    type="button"
                    className={`w-6 h-6 rounded-full border-2 transition-transform hover:scale-110 active:scale-90 ${formData.color === c ? 'border-black' : 'border-transparent'}`}
                    style={{ backgroundColor: c }}
                    onClick={() => setFormData({ ...formData, color: c })}
                  />
                ))}
              </div>
            </div>
            {saveError && (
              <div className="flex items-center gap-2 text-rose-600 bg-rose-50 p-2 rounded-lg">
                <AlertCircle size={14} />
                <span className="text-[10px] font-bold">{saveError}</span>
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => handleSaveOption(collectionName)}
                className="flex-1 py-2.5 bg-black text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 hover:bg-gray-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save size={14} /> {isSaving ? 'Saving…' : 'Save Option'}
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={resetForms}
                className="px-4 py-2.5 bg-white border border-gray-200 text-gray-500 rounded-xl text-xs font-bold hover:bg-gray-50 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2 max-h-[400px] overflow-y-auto pr-2 scrollbar-thin">
          {options.length === 0 ? (
            <div className="py-12 text-center text-gray-400 text-xs italic">
              No options found. Add one above.
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={(e) => handleConfigDragEnd(e, options, collectionName)}
            >
              <SortableContext items={options.map(o => o.id)} strategy={verticalListSortingStrategy}>
                {options.map(option => (
              <SortableItem key={option.id} id={option.id}>
              <div 
                className="flex items-center justify-between p-3 bg-white border rounded-xl hover:shadow-sm transition-shadow group ml-8"
              >
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full" style={{ backgroundColor: option.color }} />
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-gray-700">{option.name}</span>
                    {isChannel && (
                      <span className="text-[10px] font-bold bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">
                        {option.commission ?? 0}%
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  {confirmDeleteId === option.id ? (
                    <div className="flex items-center gap-2 animate-in fade-in slide-in-from-right-2">
                      <span className="text-[10px] font-bold text-gray-500 italic">Delete this item?</span>
                      <button
                        onClick={() => handleDeleteOption(collectionName, option.id)}
                        className="px-2 py-1 bg-rose-500 text-white text-[10px] font-bold rounded hover:bg-rose-600 transition-colors"
                      >
                        Yes, delete
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-1 bg-gray-100 text-gray-500 text-[10px] font-bold rounded hover:bg-gray-200 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(option.id);
                          setFormData({ 
                            name: option.name, 
                            color: option.color || COLORS[0],
                            commission: option.commission ?? 0,
                            lastCalendarYear: '',
                          });
                          setIsAdding(false);
                          setConfirmDeleteId(null);
                          setSaveError(null);
                        }}
                        className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg"
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(option.id)}
                        className="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
              </SortableItem>
                ))}
              </SortableContext>
            </DndContext>
          )}
        </div>
      </div>
    );
  };

  const renderUserManagement = () => (
    <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-200">
      <div className="flex items-center gap-3 mb-2">
        <button onClick={handleBack} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
          <ChevronLeft size={20} className="text-gray-500" />
        </button>
        <h3 className="font-bold text-lg">User Management</h3>
      </div>

      {!isAdding && !editingUserId && (
        <button
          onClick={() => {
            setIsAdding(true);
            setUserFormData({ email: '', name: '', role: 'staff' });
            setConfirmDeleteId(null);
          }}
          className="w-full py-2.5 flex items-center justify-center gap-2 bg-black text-white rounded-xl text-xs font-bold hover:bg-gray-800 transition-colors"
        >
          <Plus size={14} /> Add User
        </button>
      )}

      {(editingUserId || isAdding) && (
        <div className="p-4 bg-gray-50 rounded-2xl border border-gray-200 space-y-4 animate-in fade-in slide-in-from-top-2">
          <div className="grid grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Full Name</label>
              <input
                autoFocus
                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none"
                value={userFormData.name}
                onChange={e => setUserFormData({ ...userFormData, name: e.target.value })}
                placeholder="John Doe"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Email Address</label>
              <input
                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none"
                value={userFormData.email}
                onChange={e => setUserFormData({ ...userFormData, email: e.target.value })}
                placeholder="john@example.com"
                type="email"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Role</label>
              <select
                className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none bg-white"
                value={userFormData.role}
                onChange={e => setUserFormData({ ...userFormData, role: e.target.value as UserRole })}
              >
                <option value="staff">Staff Member</option>
                <option value="admin">Administrator</option>
              </select>
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={editingUserId ? handleSaveUser : handleCreateUser}
              className="flex-1 py-2.5 bg-black text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 hover:bg-gray-800 transition-colors"
            >
              <Save size={14} /> {editingUserId ? 'Update User' : 'Create User'}
            </button>
            <button
              onClick={resetForms}
              className="px-4 py-2.5 bg-white border border-gray-200 text-gray-500 rounded-xl text-xs font-bold hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2 max-h-[400px] overflow-y-auto pr-2 scrollbar-thin">
        {users.length === 0 ? (
          <div className="py-12 text-center text-gray-400 text-xs italic">
            No users found. Add staff/admin users here first.
          </div>
        ) : (
          users.map(user => (
            <div 
              key={user.id}
              className="flex items-center justify-between p-3 bg-white border rounded-xl hover:shadow-sm transition-shadow group"
            >
              <div className="flex items-center gap-3">
                <div className={`p-2 rounded-lg ${user.role === 'admin' ? 'bg-indigo-50 text-indigo-600' : 'bg-gray-50 text-gray-600'}`}>
                  {user.role === 'admin' ? <Shield size={16} /> : <User size={16} />}
                </div>
                <div>
                  <p className="text-sm font-bold text-gray-700">{user.name}</p>
                  <p className="text-[10px] text-gray-400 font-mono">{user.email}</p>
                  <p className="text-[10px] text-gray-300">{user.createdAt ? new Date(user.createdAt).toLocaleDateString() : ''}</p>
                </div>
              </div>
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                {confirmDeleteId === user.id ? (
                  <div className="flex items-center gap-2 animate-in fade-in slide-in-from-right-2">
                    <span className="text-[10px] font-bold text-gray-500 italic">Delete this user?</span>
                    <button
                      onClick={() => handleDeleteUser(user.id)}
                      className="px-2 py-1 bg-rose-500 text-white text-[10px] font-bold rounded hover:bg-rose-600 transition-colors"
                    >
                      Yes, delete
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-2 py-1 bg-gray-100 text-gray-500 text-[10px] font-bold rounded hover:bg-gray-200 transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      onClick={() => {
                        setEditingUserId(user.id);
                        setUserFormData({ email: user.email, name: user.name, role: user.role });
                        setConfirmDeleteId(null);
                      }}
                      className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(user.id)}
                      className="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  const renderRosterManagement = () => (
    <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-200">
      <div className="flex items-center gap-3 mb-2">
        <button onClick={handleBack} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
          <ChevronLeft size={20} className="text-gray-500" />
        </button>
        <h3 className="font-bold text-lg">Staff & Volunteers</h3>
      </div>

      {!isAdding && !editingId && (
        <button
          onClick={() => {
            setIsAdding(true);
            setFormData({ name: '', color: '#36454F', commission: 0, lastCalendarYear: '' });
          }}
          className="w-full py-2.5 flex items-center justify-center gap-2 bg-black text-white rounded-xl text-xs font-bold hover:bg-gray-800 transition-colors"
        >
          <Plus size={14} /> Add New Position
        </button>
      )}

      {(isAdding || editingId) && (
        <div className="p-4 bg-gray-50 rounded-2xl border border-gray-200 space-y-4 animate-in fade-in slide-in-from-top-2">
          <div>
            <label className="block text-[10px] font-bold text-gray-400 mb-1 uppercase">Position Name</label>
            <input
              autoFocus
              className="w-full px-4 py-2 border rounded-lg focus:ring-2 focus:ring-black outline-none"
              value={formData.name}
              onChange={e => setFormData({ ...formData, name: e.target.value })}
              placeholder="e.g. Host, Yoga Teacher, Kitchen..."
            />
          </div>

          <div>
            <label className="block text-[10px] font-bold text-gray-400 mb-2 uppercase">Color Member Bar</label>
            <div className="flex flex-wrap gap-2">
              {COLORS.map(c => (
                <button
                  key={c}
                  type="button"
                  className={`w-6 h-6 rounded-full border-2 transition-transform hover:scale-110 active:scale-90 ${formData.color === c ? 'border-black' : 'border-transparent'}`}
                  style={{ backgroundColor: c }}
                  onClick={() => setFormData({ ...formData, color: c })}
                />
              ))}
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => {
                handleSaveOption('teamPositions');
              }}
              className="flex-1 py-2.5 bg-black text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 hover:bg-gray-800 transition-colors"
            >
              <Save size={14} /> {editingId ? 'Update Position' : 'Create Position'}
            </button>
            <button
              onClick={resetForms}
              className="px-4 py-2.5 bg-white border border-gray-200 text-gray-500 rounded-xl text-xs font-bold hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2 max-h-[400px] overflow-y-auto pr-2 scrollbar-thin">
        {teamPositions.length === 0 ? (
          <div className="py-12 text-center text-gray-400 text-xs italic">
            No positions found. Add one above.
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleRosterDragEnd}
          >
            <SortableContext 
              items={teamPositions.map(p => p.id)}
              strategy={verticalListSortingStrategy}
            >
              {teamPositions.map(pos => (
                <SortableItem key={pos.id} id={pos.id}>
                  <div className="flex items-center justify-between p-3 bg-white border rounded-xl hover:shadow-sm transition-shadow group ml-8">
                    <div className="flex items-center gap-3">
                      <div className="w-3 h-3 rounded-full" style={{ backgroundColor: pos.color }} />
                      <span className="text-sm font-semibold text-gray-700">{pos.name}</span>
                    </div>
                    <div className="flex items-center gap-1 opacity-100 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                      {confirmDeleteId === pos.id ? (
                        <div className="flex items-center gap-2 animate-in fade-in slide-in-from-right-2">
                          <span className="text-[10px] font-bold text-gray-500 italic">Delete this position?</span>
                          <button
                            onClick={() => handleDeleteOption('teamPositions', pos.id)}
                            className="px-2 py-1 bg-rose-500 text-white text-[10px] font-bold rounded hover:bg-rose-600 transition-colors"
                          >
                            Yes, delete
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 bg-gray-100 text-gray-500 text-[10px] font-bold rounded hover:bg-gray-200 transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            onClick={() => {
                              setEditingId(pos.id);
                              setFormData({ 
                                name: pos.name, 
                                color: pos.color,
                                commission: 0,
                                lastCalendarYear: '',
                              });
                              setIsAdding(false);
                              setConfirmDeleteId(null);
                            }}
                            className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(pos.id)}
                            className="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </SortableItem>
              ))}
            </SortableContext>
          </DndContext>
        )}
      </div>
    </div>
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Settings">
      <div className="min-h-[400px]">
        {view === 'menu' && (
          <div className="space-y-1 animate-in fade-in slide-in-from-left-4 duration-200">

            {/* Property */}
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1 pt-2 pb-1">Property</p>
            <button
              onClick={() => navigateToView('rooms')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Rooms</h4>
                <p className="text-xs text-gray-500">Physical rooms, colors and display order</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            <button
              onClick={() => navigateToView('retreats')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Retreats</h4>
                <p className="text-xs text-gray-500">Programs, runs, and calendar dates</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            {/* Booking Config */}
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1 pt-4 pb-1">Booking Config</p>
            <button
              onClick={() => navigateToView('types')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Booking Types</h4>
                <p className="text-xs text-gray-500">Labels and colors used on booking bars</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            <button
              onClick={() => navigateToView('channels')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Booking Channels</h4>
                <p className="text-xs text-gray-500">OTAs, direct bookings and commission rates</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            <button
              onClick={() => navigateToView('paymentChannels')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Payment Channels</h4>
                <p className="text-xs text-gray-500">Payment processors and commission rates</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            {/* Finances */}
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1 pt-4 pb-1">Finances</p>
            <button
              onClick={() => navigateToView('expenseCategories')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Expense Categories</h4>
                <p className="text-xs text-gray-500">Monthly expense groups — e.g. living, operating, tax</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            {/* Team & People */}
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1 pt-4 pb-1">Team & People</p>
            <button
              onClick={() => navigateToView('roster')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Staff & Volunteers</h4>
                <p className="text-xs text-gray-500">Staff & volunteer positions and calendar assignments</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            <button
              onClick={() => navigateToView('users')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Users & Access</h4>
                <p className="text-xs text-gray-500">Who can log in and what they can do</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            {/* Interface */}
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1 pt-4 pb-1">Interface</p>
            <button
              onClick={() => navigateToView('display')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Calendar bar fields</h4>
                <p className="text-xs text-gray-500">Control which fields appear on booking and staff bars</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>

            {/* Admin */}
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1 pt-4 pb-1">Admin</p>
            <button
              onClick={() => navigateToView('activity')}
              className="w-full flex items-center justify-between p-4 bg-white border rounded-2xl hover:border-blue-200 hover:bg-blue-50 transition-all group"
            >
              <div className="text-left">
                <h4 className="font-bold text-gray-900">Activity & recovery</h4>
                <p className="text-xs text-gray-500">Recent actions and restore deleted items</p>
              </div>
              <ChevronRight size={18} className="text-gray-300 group-hover:text-blue-500 group-hover:translate-x-1 transition-all" />
            </button>
          </div>
        )}

        {view === 'types' && renderConfigList(bookingTypes, 'bookingTypes', 'Booking Types')}
        {view === 'channels' && renderConfigList(bookingChannels, 'bookingChannels', 'Booking Channels')}
        {view === 'paymentChannels' && renderConfigList(paymentChannels, 'paymentChannels', 'Payment Channels')}
        {view === 'expenseCategories' && renderConfigList(expenseCategories, 'expenseCategories', 'Expense Categories')}
        {view === 'users' && renderUserManagement()}
        {view === 'rooms' && renderRoomsManagement()}
        {view === 'retreats' && renderRetreatsManagement()}
        {view === 'roster' && renderRosterManagement()}
        {view === 'display' && renderCalendarDisplayManagement()}

        {view === 'activity' && (
          <div className="animate-in fade-in slide-in-from-right-4 duration-200">
            <div className="flex items-center gap-3 mb-4">
              <button onClick={handleBack} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
                <ChevronLeft size={20} className="text-gray-500" />
              </button>
              <div className="flex items-center gap-2">
                <ClipboardList size={16} className="text-gray-400" />
                <h3 className="font-bold text-gray-900">Activity & recovery</h3>
              </div>
            </div>

            {recoverableItems.length > 0 && (
              <div className="mb-5 space-y-2">
                <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1">
                  Recoverable ({recoverableItems.length})
                </p>
                <p className="text-xs text-gray-400 px-1 pb-1">
                  Deleted items stay recoverable for 30 days.
                </p>
                <div className="space-y-2">
                  {recoverableItems.map(item => renderRecoverableRow(item))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-gray-400 px-1">
                Recent activity
              </p>
              {activityLog.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 gap-3 text-gray-400">
                  <ClipboardList size={28} strokeWidth={1.5} />
                  <p className="text-sm font-bold">No activity yet</p>
                  <p className="text-xs text-center text-gray-400">Actions will appear here as bookings are created, updated, or deleted.</p>
                </div>
              ) : (
                <div className="space-y-1 max-h-[50vh] overflow-y-auto pr-1">
                  {activityLog.map(entry => {
                    let timeStr = '';
                    try { timeStr = format(parseISO(entry.timestamp), 'dd MMM · HH:mm'); } catch { timeStr = entry.timestamp; }
                    const actionColors: Record<string, string> = {
                      created: 'bg-green-100 text-green-700',
                      updated: 'bg-blue-100 text-blue-700',
                      deleted: 'bg-rose-100 text-rose-700',
                      restored: 'bg-amber-100 text-amber-700',
                    };
                    const canRestore = entry.action === 'deleted'
                      && recoverableKeys.has(recoverableKey(entry.entityType, entry.entityId));
                    const restoreItem = canRestore
                      ? recoverableItems.find(
                        item => item.entityType === entry.entityType && item.id === entry.entityId,
                      )
                      : undefined;
                    const restoreKey = restoreItem
                      ? recoverableKey(restoreItem.entityType, restoreItem.id)
                      : null;
                    const isRestoring = restoreKey != null && restoringKey === restoreKey;

                    return (
                      <div key={entry.id} className="flex items-start gap-3 p-3 rounded-xl hover:bg-gray-50 transition-colors">
                        <span className={`shrink-0 mt-0.5 px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider ${actionColors[entry.action] ?? 'bg-gray-100 text-gray-500'}`}>
                          {entry.action}
                        </span>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-gray-800 leading-snug">{entry.summary}</p>
                          <p className="text-[10px] text-gray-400 mt-0.5">{entry.userName || entry.userEmail} · {timeStr}</p>
                        </div>
                        {restoreItem && (
                          <button
                            type="button"
                            disabled={isRestoring}
                            onClick={() => handleRestore(restoreItem)}
                            className="flex items-center gap-1 px-2.5 py-1.5 bg-white border border-gray-200 rounded-lg text-[10px] font-bold text-gray-700 hover:bg-gray-50 transition-colors shrink-0 disabled:opacity-50"
                          >
                            <RotateCcw size={11} />
                            {isRestoring ? '…' : 'Restore'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
