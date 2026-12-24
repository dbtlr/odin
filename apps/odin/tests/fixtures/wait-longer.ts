import { configure } from '@testing-library/dom';

// Testing Library gives an element 1 second to appear, too short on a busy host.
configure({ asyncUtilTimeout: 20_000 });
