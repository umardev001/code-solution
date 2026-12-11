import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import type { SetupStatus } from '@qrmenu/shared';
import { api } from './api';

/** Home and Login send the server PC to the wizard while it is not done yet. */
export function useSetupRedirect(): void {
  const navigate = useNavigate();
  useEffect(() => {
    let alive = true;
    api.get<SetupStatus>('/setup').then(
      (s) => {
        if (alive && s.needed && s.allowed) navigate('/setup', { replace: true });
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [navigate]);
}
