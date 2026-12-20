/**
 * Conformance fixture: the probe clause. On Probe it always writes its
 * state and notifies first, then answers ProbeCounted, or ProbeDeclined
 * when the request asks it to decline: a decline must discard the write
 * and the notification (the clause call is a savepoint).
 *
 * Fixture logic names its types by $class: it is not a product template,
 * and codegen does not generate factories for it.
 */
import { defineLogic } from '@accordproject/template-engine';

const API = 'org.conformance.probe.api@1.0.0';
const NS = 'org.conformance.probeclause@1.0.0';
const type = (fqn: string) => ({ $class: fqn }) as never;

export default defineLogic<any>()
  .init((self) => {
    self.setState({ $class: `${NS}.ProbeClauseState`, count: 0 });
  })
  .on(type(`${API}.Probe`), (request: { decline: boolean }, self) => {
    const count = self.state.count + 1;
    self.setState({ $class: `${NS}.ProbeClauseState`, count });
    self.notify({ $class: `${API}.ProbeNoted`, count });
    if (request.decline) return { $class: `${API}.ProbeDeclined`, reason: `Declined probe ${count}, after writing` };
    return { $class: `${API}.ProbeCounted`, count };
  });
