import { useState, useEffect, useMemo } from 'react';
import { useArchitectureStore } from '../../store/architectureStore';
import { handleApiRequest, primaryKeyOf, type ApiRequest, type RowEnvironment } from '@zero-dollar/ir-core';
import { rowKey } from '../../lib/columnLinks';
import {
  ActiveReqTab,
  BodyMode,
  EndpointSelection,
  KeyValueField,
  PlaygroundResponseState,
  QueryParamRow,
  STATUS_TEXT,
  VERB_PILL_STYLES,
  formatByteSize,
  getEndpointMeta,
} from './playground/playgroundTypes';
import { buildRequestBody, jsonToRows, rowsToJson } from './playground/requestBody';
import { PlaygroundSidebar } from './playground/PlaygroundSidebar';
import { PlaygroundParamsTab } from './playground/PlaygroundParamsTab';
import { PlaygroundBodyTab } from './playground/PlaygroundBodyTab';
import { PlaygroundResponsePanel } from './playground/PlaygroundResponsePanel';

/** Gives a request the same time and new IDs every time it runs, so what is stored is what was shown. */
function repeatableEnvironment(): () => RowEnvironment {
  const now = new Date().toISOString();
  const ids: string[] = [];
  return () => {
    let next = 0;
    return { now: () => now, uuid: () => (ids[next++] ??= crypto.randomUUID()) };
  };
}

export function ApiPlaygroundView() {
  const {
    present,
    setIsApiPlaygroundOpen,
    changeDesign,
    showToast,
  } = useArchitectureStore();

  const defaultEntity =
    present.entities.find((e) => e.name === 'orders')?.name ||
    present.entities[0]?.name ||
    '';

  const [selectedEp, setSelectedEp] = useState<EndpointSelection>({
    entityName: defaultEntity,
    methodType: 'GET_LIST',
  });

  const [activeTab, setActiveTab] = useState<ActiveReqTab>('params');
  const [bodyMode, setBodyMode] = useState<BodyMode>('table');

  const [pathIdParam, setPathIdParam] = useState<string>('');
  const [queryParams, setQueryParams] = useState<QueryParamRow[]>([
    { id: 'qp_1', enabled: false, key: '', value: '' },
  ]);

  const [kvFields, setKvFields] = useState<KeyValueField[]>([]);
  const [requestBodyText, setRequestBodyText] = useState<string>('{\n  \n}');
  const [isAdmin, setIsAdmin] = useState(false);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [responseState, setResponseState] =
    useState<PlaygroundResponseState | null>(null);

  const targetEntity = present.entities.find(
    (e) => e.name === selectedEp.entityName
  );

  const pkFieldNames = useMemo(() => {
    if (!targetEntity) return ['id'];
    return primaryKeyOf(targetEntity);
  }, [targetEntity]);

  const pkFieldName = pkFieldNames.join('::');

  useEffect(() => {
    if (!targetEntity && present.entities.length > 0) {
      setSelectedEp({
        entityName: present.entities[0].name,
        methodType: 'GET_LIST',
      });
    }
  }, [present.entities, targetEntity]);

  const hydratePayloadForRow = (rowId?: string) => {
    if (!targetEntity) return;
    const rows = targetEntity.seedData || [];
    const matchedRow =
      rowId !== undefined
        ? rows.find(
            (r) =>
              rowKey(targetEntity, r) === rowId.trim()
          )
        : rows[0];

    const { kvFields: nextKv, jsonText } = buildRequestBody(
      present,
      targetEntity,
      selectedEp.methodType,
      matchedRow
    );
    setKvFields(nextKv);
    setRequestBodyText(jsonText);
    setJsonError(null);
  };

  // When switching endpoint or entity, initialize pathIdParam and tabs
  useEffect(() => {
    setResponseState(null);
    if (!targetEntity) return;

    const firstRow = targetEntity.seedData?.[0];
    const initialId = firstRow
      ? rowKey(targetEntity, firstRow)
      : '';
    setPathIdParam(initialId);

    const needsBody =
      selectedEp.methodType === 'POST' || selectedEp.methodType === 'PUT';
    setActiveTab(needsBody ? 'body' : 'params');

    if (needsBody) {
      hydratePayloadForRow(initialId);
    }
  }, [selectedEp.entityName, selectedEp.methodType, targetEntity?.name]);

  // When user picks a different target record ID in PUT mode, load that record's current fields into the body
  const handleSelectTargetId = (newId: string) => {
    setPathIdParam(newId);
    if (selectedEp.methodType === 'PUT') {
      hydratePayloadForRow(newId);
    }
  };

  const handleSyncKvToJson = (updatedKv: KeyValueField[]) => {
    setKvFields(updatedKv);
    setRequestBodyText(rowsToJson(updatedKv, targetEntity));
    setJsonError(null);
  };

  const handleRawJsonChange = (raw: string) => {
    setRequestBodyText(raw);
    try {
      const nextKv = jsonToRows(raw, present, targetEntity);
      setJsonError(null);
      if (nextKv) setKvFields(nextKv);
    } catch (err: any) {
      setJsonError(err.message);
    }
  };

  const handleExecute = () => {
    if (!targetEntity) return;
    let requestBody: unknown;
    if (needsBody) {
      try {
        requestBody = JSON.parse(requestBodyText);
      } catch (err) {
        setJsonError((err as Error).message);
        return;
      }
    }
    const request: ApiRequest = {
      method: activeMeta.verb as 'GET' | 'POST' | 'PUT' | 'DELETE',
      table: targetEntity.name,
      key: hasAnyIdInUrl ? pathIdParam.trim() : undefined,
      query: Object.fromEntries(
        queryParams.filter((q) => q.enabled && q.key.trim()).map((q) => [q.key.trim(), q.value.trim()])
      ),
      body: requestBody,
      isAdmin,
    };
    const environment = repeatableEnvironment();
    const response = handleApiRequest(present, request, environment());
    if (response.ir !== present) {
      try {
        changeDesign((ir) => {
          // If someone else's change comes first, the request has to succeed after it too.
          const again = handleApiRequest(ir, request, environment());
          if (again.status >= 400) throw new Error(`${request.method} ${liveUrlPreview} answered ${again.status}.`);
          return again.ir;
        });
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'That change was not possible.');
        return;
      }
    }
    const text = JSON.stringify(response.body, null, 2);
    setResponseState({
      status: response.status,
      statusText: STATUS_TEXT[response.status] ?? '',
      summaryMessage: `${activeMeta.verb} ${liveUrlPreview}`,
      sizeLabel: formatByteSize(text),
      body: text,
    });
  };

  const activeMeta = getEndpointMeta(
    selectedEp.entityName,
    selectedEp.methodType
  );

  const needsTableIdParam =
    selectedEp.methodType === 'DELETE' || selectedEp.methodType === 'GET_ID';
  const needsIdParam = selectedEp.methodType === 'PUT';
  const hasAnyIdInUrl = needsIdParam || needsTableIdParam;
  const needsBody =
    selectedEp.methodType === 'POST' || selectedEp.methodType === 'PUT';

  const existingRowsWithLabels = useMemo(() => {
    if (!targetEntity?.seedData) return [];
    const labelField = targetEntity.fields.find(
      (f) =>
        !pkFieldNames.includes(f.name) &&
        (f.type === 'string' || f.type === 'number')
    )?.name;

    return targetEntity.seedData
      .map((r, idx) => {
        const idVal = rowKey(targetEntity, r);
        const preview =
          labelField && r[labelField]
            ? ` — ${String(r[labelField]).slice(0, 24)}`
            : '';
        return {
          idVal,
          label: `Row #${idx + 1}: ${idVal.slice(0, 20)}${
            idVal.length > 20 ? '…' : ''
          }${preview}`,
        };
      })
      .filter((item) => Boolean(item.idVal));
  }, [targetEntity, pkFieldNames]);

  const existingIds = useMemo(
    () => existingRowsWithLabels.map((item) => item.idVal),
    [existingRowsWithLabels]
  );

  const liveUrlPreview = useMemo(() => {
    const base = `/v1/${selectedEp.entityName.toLowerCase()}`;
    if (hasAnyIdInUrl) return `${base}/${pathIdParam.trim() || ':id'}`;
    if (selectedEp.methodType === 'GET_LIST') {
      const qs = queryParams
        .filter((q) => q.enabled && q.key.trim())
        .map(
          (q) =>
            `${encodeURIComponent(q.key.trim())}=${encodeURIComponent(
              q.value.trim()
            )}`
        )
        .join('&');
      return qs ? `${base}?${qs}` : base;
    }
    return base;
  }, [selectedEp, hasAnyIdInUrl, pathIdParam, queryParams]);

  return (
    <div className="absolute inset-0 z-28 flex flex-col bg-[#0b0c10] select-none">
      {/* Top Header */}
      <div className="h-[58px] px-5 border-b border-white/[0.09] flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={() => setIsApiPlaygroundOpen(false)}
          className="px-3.5 py-2 rounded-[8px] border border-white/[0.09] bg-[#14161d] hover:bg-white/[0.06] text-[12.5px] flex items-center gap-2 cursor-pointer transition-colors"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="w-3.5 h-3.5 text-[#8a8b9a]"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
          Schema Visualizer
        </button>
        <span className="text-[10px] font-mono px-2.5 py-1 rounded-full uppercase tracking-[0.4px] text-[#3fc6d8] bg-[#3fc6d8]/14 font-semibold">
          REST Client
        </span>
        <span className="font-mono text-[15px] font-semibold text-[#e8e8ee]">
          API Playground
        </span>
        <span className="text-[12px] text-[#565766] ml-1">
          Runs the same rules as the exported API, on your sample rows
        </span>
        <label className="ml-auto flex items-center gap-2 text-[12px] text-[#8a8b9a] cursor-pointer">
          <input
            type="checkbox"
            checked={isAdmin}
            onChange={(e) => setIsAdmin(e.target.checked)}
            className="accent-[#e08a3c] cursor-pointer"
          />
          Send as admin
        </label>
      </div>

      {/* Main Split Body */}
      <div className="flex-1 flex overflow-hidden">
        <PlaygroundSidebar
          entities={present.entities}
          selectedEp={selectedEp}
          onSelectEndpoint={setSelectedEp}
        />

        <div className="flex-1 overflow-y-auto p-6">
          {targetEntity ? (
            <div className="max-w-4xl space-y-4">
              {/* URL Bar + Send Button */}
              <div className="flex items-center gap-2.5">
                <div className="flex-1 flex items-center bg-[#101219] border border-white/[0.1] rounded-[10px] p-1.5 gap-2.5">
                  <span
                    className={`px-3 py-1.5 rounded-[7px] font-mono text-[11px] font-semibold uppercase border ${
                      VERB_PILL_STYLES[activeMeta.verb]
                    }`}
                  >
                    {activeMeta.verb}
                  </span>
                  <span className="font-mono text-[13.5px] text-[#e8e8ee] select-text truncate">
                    {liveUrlPreview}
                  </span>
                  <span className="ml-auto text-[11.5px] text-[#565766] pr-2 hidden md:inline">
                    {activeMeta.desc}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleExecute}
                  className="px-6 py-2.5 rounded-[10px] text-[13px] font-semibold text-[#1a1206] bg-gradient-to-br from-[#e08a3c] to-[#c9692a] hover:brightness-110 cursor-pointer transition-all shadow-lg shrink-0"
                >
                  Send
                </button>
              </div>

              {/* Dedicated Target Record Selector Bar for PUT /{id} */}
              {needsIdParam && (
                <div className="flex flex-wrap items-center gap-3 px-4 py-3 rounded-xl bg-[#14161d] border border-white/[0.09]">
                  <span className="text-[11.5px] font-mono font-semibold text-[#3fc6d8] uppercase tracking-wider">
                    Target Record to Modify ({pkFieldName}):
                  </span>

                  <select
                    value={existingIds.includes(pathIdParam) ? pathIdParam : ''}
                    onChange={(e) => {
                      if (e.target.value) handleSelectTargetId(e.target.value);
                    }}
                    className="bg-[#0b0c10] border border-white/[0.12] focus:border-[#3fc6d8]/60 rounded-lg px-3 py-1.5 font-mono text-[12px] text-[#e8e8ee] outline-none cursor-pointer min-w-[240px]"
                  >
                    <option value="">
                      {existingRowsWithLabels.length > 0
                        ? `Select existing ${targetEntity.name} row (${existingRowsWithLabels.length})…`
                        : `No seeded rows in ${targetEntity.name} yet`}
                    </option>
                    {existingRowsWithLabels.map((item, i) => (
                      <option key={i} value={item.idVal}>
                        {item.label}
                      </option>
                    ))}
                  </select>

                  <span className="text-[11px] font-mono text-[#565766]">
                    or ID:
                  </span>

                  <input
                    type="text"
                    value={pathIdParam}
                    onChange={(e) => handleSelectTargetId(e.target.value)}
                    placeholder={`Paste ${pkFieldName} value…`}
                    className="flex-1 min-w-[200px] bg-[#0b0c10] border border-white/[0.09] focus:border-[#e08a3c]/60 rounded-lg px-3 py-1.5 font-mono text-[12px] text-[#e8e8ee] outline-none"
                  />
                </div>
              )}

              {/* Request Tabs */}
              <div className="border border-white/[0.09] rounded-xl bg-[#101219] overflow-hidden">
                <div className="px-4 border-b border-white/[0.08] bg-[#14161d]/70 flex items-center gap-6 h-[42px]">
                  <button
                    type="button"
                    onClick={() => setActiveTab('params')}
                    className={`h-full text-[12.5px] font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                      activeTab === 'params'
                        ? 'border-[#e08a3c] text-[#e8e8ee]'
                        : 'border-transparent text-[#8a8b9a] hover:text-[#e8e8ee]'
                    }`}
                  >
                    Params
                    {needsTableIdParam && (
                      <span className="w-1.5 h-1.5 rounded-full bg-[#e08a3c]" />
                    )}
                  </button>

                  {needsBody && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('body')}
                      className={`h-full text-[12.5px] font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                        activeTab === 'body'
                          ? 'border-[#e08a3c] text-[#e8e8ee]'
                          : 'border-transparent text-[#8a8b9a] hover:text-[#e8e8ee]'
                      }`}
                    >
                      {selectedEp.methodType === 'PUT'
                        ? 'Update Body'
                        : 'Create Body'}
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/[0.06] text-[#8fbf6b]">
                        {bodyMode === 'table' ? 'form-table' : 'json'}
                      </span>
                    </button>
                  )}
                </div>

                {activeTab === 'params' && (
                  <PlaygroundParamsTab
                    targetEntity={targetEntity}
                    methodType={selectedEp.methodType}
                    needsIdParam={needsTableIdParam}
                    pkFieldName={pkFieldName}
                    pathIdParam={pathIdParam}
                    onChangePathId={handleSelectTargetId}
                    existingIds={existingIds}
                    queryParams={queryParams}
                    onChangeQueryParams={setQueryParams}
                    onSwitchToBody={() => setActiveTab('body')}
                  />
                )}

                {activeTab === 'body' && needsBody && (
                  <PlaygroundBodyTab
                    bodyMode={bodyMode}
                    onChangeBodyMode={setBodyMode}
                    kvFields={kvFields}
                    onSyncKvToJson={handleSyncKvToJson}
                    requestBodyText={requestBodyText}
                    onRawJsonChange={handleRawJsonChange}
                    jsonError={jsonError}
                    onPrettifyJson={() => {
                      try {
                        setRequestBodyText(
                          JSON.stringify(JSON.parse(requestBodyText), null, 2)
                        );
                        setJsonError(null);
                      } catch (e: any) {
                        setJsonError(e.message);
                      }
                    }}
                    onResetSample={() => hydratePayloadForRow(pathIdParam)}
                  />
                )}
              </div>

              <PlaygroundResponsePanel
                responseState={responseState}
                onCopyJson={() => {
                  if (responseState) {
                    navigator.clipboard.writeText(responseState.body);
                    showToast('Response JSON copied');
                  }
                }}
              />
            </div>
          ) : (
            <div className="text-[13px] text-[#565766] font-mono">
              Add a table on the canvas to test REST endpoints.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
