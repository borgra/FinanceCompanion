import { useMemo, useState } from 'react';
import type { AccountRepository } from '../domain/accountRepository';
import type { HoldingRepository } from '../domain/holdingRepository';
import type { IncomeSourceRepository } from '../domain/incomeSourceRepository';
import type { RetirementPlanRepository } from '../domain/retirementPlanRepository';
import { createProjectionPeriod, type ProjectionMode } from '../domain/projectionPeriod';
import { ProjectionPeriodControls } from '../components/ProjectionPeriodControls';
import { useLocalProjectionMonth } from '../hooks/useLocalProjectionMonth';
import { FundingSchedulePage } from './FundingSchedulePage';
import { HoldingsPage } from './HoldingsPage';
import { PassiveIncomePage } from './PassiveIncomePage';
import { RetirementPlanningPage } from '../features/retirementPlanning/RetirementPlanningPage';

type InvestingSectionId =
  | 'funding-schedule'
  | 'holdings'
  | 'passive-income'
  | 'retirement-planning';

type InvestingSection = {
  id: InvestingSectionId;
  label: string;
  title: string;
  description: string;
};

const investingSections: InvestingSection[] = [
  {
    id: 'funding-schedule',
    label: 'Funding Schedule',
    title: 'Funding Schedule',
    description: 'Plan recurring contributions and upcoming transfer timing.',
  },
  {
    id: 'holdings',
    label: 'Holdings',
    title: 'Holdings',
    description: 'Review current positions, allocation, and portfolio balance.',
  },
  {
    id: 'passive-income',
    label: 'Passive Income',
    title: 'Passive Income',
    description: 'Track dividends, distributions, and expected recurring income.',
  },
  {
    id: 'retirement-planning',
    label: 'Retirement Planning',
    title: 'Retirement Planning',
    description: 'Model long-term targets, timelines, and retirement readiness.',
  },
];
const fallbackRetirementPlanRepository: RetirementPlanRepository = {
  get: async () => undefined,
  put: async (plan) => plan,
};


type InvestingPageProps = {
  accountRepository: AccountRepository;
  holdingRepository: HoldingRepository;
  incomeRepository: IncomeSourceRepository;
  retirementPlanRepository?: RetirementPlanRepository;
};

export function InvestingPage({ accountRepository, holdingRepository, incomeRepository, retirementPlanRepository }: InvestingPageProps) {
  const resolvedRetirementPlanRepository = retirementPlanRepository ?? fallbackRetirementPlanRepository;
  const [activeSectionId, setActiveSectionId] =
    useState<InvestingSectionId>('funding-schedule');
  const { currentMonthCode, refreshCurrentMonth } = useLocalProjectionMonth();
  const [calendarYear, setCalendarYear] = useState<number>();
  const [periodMode, setPeriodMode] = useState<ProjectionMode>('calendar');
  const period = useMemo(
    () => createProjectionPeriod(currentMonthCode, calendarYear, periodMode),
    [currentMonthCode, calendarYear, periodMode],
  );

  const activeSection = useMemo(
    () =>
      investingSections.find((section) => section.id === activeSectionId) ??
      investingSections[0],
    [activeSectionId],
  );

  return (
    <section className="investing-shell">
      <header className="page-header compact-header">
        <div className="page-header-text">
          <h1>Investing</h1>
          <p>Track portfolio growth, holdings, and investment planning here.</p>
        </div>
      </header>

      <section
        className="toolbar projection-toolbar"
        aria-label={activeSection.id === 'retirement-planning' ? 'Investing sections' : 'Investing sections and timeframe'}
      >
        <div className="filter-tabs" role="tablist" aria-label="Investing sections">
          {investingSections.map((section) => (
            <button
              aria-controls={`investing-panel-${section.id}`}
              aria-selected={section.id === activeSectionId}
              className="filter-tab"
              id={`investing-tab-${section.id}`}
              key={section.id}
              role="tab"
              type="button"
              onClick={() => {
                refreshCurrentMonth();
                setActiveSectionId(section.id);
              }}
            >
              {section.label}
            </button>
          ))}
        </div>
        {activeSection.id !== 'retirement-planning' ? (
          <ProjectionPeriodControls
            period={period}
            onCalendarYearChange={setCalendarYear}
            onToggle={() => {
              refreshCurrentMonth();
              setPeriodMode((current) => current === 'calendar' ? 'rolling' : 'calendar');
            }}
          />
        ) : null}
      </section>

      {activeSection.id === 'funding-schedule' ? (
        <section
          aria-labelledby={`investing-tab-${activeSection.id}`}
          id={`investing-panel-${activeSection.id}`}
          role="tabpanel"
        >
          <FundingSchedulePage
            accountRepository={accountRepository}
            incomeRepository={incomeRepository}
            period={period}
          />
        </section>
      ) : activeSection.id === 'holdings' ? (
        <section
          aria-labelledby={`investing-tab-${activeSection.id}`}
          id={`investing-panel-${activeSection.id}`}
          role="tabpanel"
        >
          <HoldingsPage
            accountRepository={accountRepository}
            holdingRepository={holdingRepository}
            period={period}
          />
        </section>
      ) : activeSection.id === 'passive-income' ? (
        <section
          aria-labelledby={`investing-tab-${activeSection.id}`}
          id={`investing-panel-${activeSection.id}`}
          role="tabpanel"
        >
          <PassiveIncomePage holdingRepository={holdingRepository} period={period} />
        </section>
      ) : (
        <section
          aria-labelledby={`investing-tab-${activeSection.id}`}
          id={`investing-panel-${activeSection.id}`}
          role="tabpanel"
        >
          <RetirementPlanningPage
            accountRepository={accountRepository}
            holdingRepository={holdingRepository}
            retirementPlanRepository={resolvedRetirementPlanRepository}
            onAddHoldings={() => setActiveSectionId('holdings')}
          />
          <p className="sr-only">{activeSection.description}</p>
        </section>
      )}
    </section>
  );
}
