import React, { useState } from 'react';
import { useApp } from '../lib/app';
import { Tabs, DemoBanner } from '../components/ui';
import { useGreenhouses, GhSelect } from '../components/common';
import { RootZoneTab, DrainChecksTab, SoilTestsTab, SubstratesTab } from '../components/rootzone';

/** Substrate & root zone (SRS 3.6): per-zone root-zone status, drain checks, soil tests, growing media and their replacement. */
export default function Substrate() {
  const { L } = useApp();
  const [tab, setTab] = useState('overview');
  const ghs = useGreenhouses(); const gid = ghs.sel;
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Substrate & Root Zone', '基质与根区')}</h1><div className="spacer" /><GhSelect list={ghs.list} value={gid} onChange={ghs.setSel} /></div>
      <DemoBanner />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'overview', label: L('Root Zone', '根区概况') }, { key: 'drain', label: L('Drain Checks', '回液检测') }, { key: 'soil', label: L('Soil Tests', '土壤检测') }, { key: 'media', label: L('Substrates', '栽培基质') }]} />
      <div className="mt">
        {tab === 'overview' && gid && <RootZoneTab gid={gid} />}
        {tab === 'drain' && gid && <DrainChecksTab gid={gid} />}
        {tab === 'soil' && gid && <SoilTestsTab gid={gid} />}
        {tab === 'media' && <SubstratesTab gid={gid} />}
      </div>
    </>
  );
}
